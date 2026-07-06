import { mkdirSync, writeFileSync, readFileSync, existsSync, renameSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { vectorsPath, metaPath, derivedDir, notesDir } from "./config.mjs";
import { noteEmbedText, parseNote } from "./schema.mjs";
import { embed as defaultEmbed } from "./embed.mjs";

function normalize(vec) {
  let n = 0; for (const x of vec) n += x * x;
  n = Math.sqrt(n) + 1e-9;
  return vec.map((x) => x / n);
}

// tmp 파일에 먼저 쓰고 rename으로 교체 — 쓰기 도중 프로세스가 죽어도
// 기존 파일이 반쪽짜리(torn write)로 남지 않는다(원자 교체).
function atomicWrite(path, data) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function emptyIndex() {
  return { dim: 0, rows: new Float32Array(0), meta: [], mu: null };
}

// mu(코퍼스 평균벡터) 로드 — 없거나(구 인덱스) dim이 안 맞으면 null 반환(센터링 스킵).
function loadMu(dim) {
  const muPath = `${vectorsPath()}.mu`;
  if (!existsSync(muPath)) return null;
  try {
    const buf = readFileSync(muPath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const mu = new Float32Array(ab);
    return mu.length === dim ? mu : null;
  } catch (e) {
    console.error(`[vault-downy] mu 파일 로드 실패, 센터링 스킵: ${e.message}`);
    return null;
  }
}

// meta.jsonl을 라인별로 안전 파싱한다. 손상된 줄은 skip하고 나머지는 그대로 로드한다
// (전체 throw 금지). validRowIndices는 vectors.bin에서 어느 행이 살아남았는지 추적해
// meta 배열과의 정렬(행 i ↔ meta[i])을 압축 후에도 유지하기 위함.
function parseMetaLines(raw) {
  const lines = raw.split("\n").filter((l) => l.trim());
  const meta = [];
  const validRowIndices = [];
  lines.forEach((line, i) => {
    try {
      meta.push(JSON.parse(line));
      validRowIndices.push(i);
    } catch (e) {
      console.error(`[vault-downy] meta.jsonl 손상 라인 skip (${i + 1}번째 줄): ${e.message}`);
    }
  });
  return { meta, validRowIndices, lineCount: lines.length };
}

// mean-centering: 정규화된 벡터에서 코퍼스 평균(mu)을 뺀 뒤 재정규화한다.
// 목적(anisotropy 완화): 임베딩이 특정 방향으로 쏠려있으면(anisotropy) 서로 무관한
// 노트끼리도 코사인이 부풀려진다. mu를 제거하면 그 공통 성분이 빠져 무관한 쌍의
// 유사도가 낮아지고 실제 관련 있는 쌍과의 구분(분산)이 넓어진다.
// 주의: 이 변환은 코사인의 "절대 스케일"을 바꾼다 — SCORE_FLOOR 같은 절대 임계는
// 더 이상 유효하지 않다(웨이브3 T10이 상대/표준화 임계로 교체할 전제). 여기서는
// 벡터 변환만 담당하고 게이트/floor 로직은 건드리지 않는다.
function centerAndRenormalize(normalizedVec, mu) {
  if (!mu) return normalizedVec; // mu 없음(구 인덱스) — 센터링 skip, 정규화만 유지
  const centered = normalizedVec.map((x, i) => x - (mu[i] ?? 0));
  let sumSq = 0; for (const x of centered) sumSq += x * x;
  // 벡터가 mu와 거의 평행(코퍼스 크기 1처럼 퇴화된 경우 등)이면 차감 후 거의 0벡터가
  // 되어 재정규화가 방향을 잃는다 — 이 경우 정보 손실을 피하기 위해 센터링 없이
  // 원 정규화 벡터를 그대로 사용한다.
  if (sumSq < 1e-12) return normalizedVec;
  return normalize(centered);
}

// 쿼리 벡터 준비: 정규화 → mu 차감 → 재정규화. 인덱스 쪽(prepareRow)과 동일 변환.
// retrieve.mjs의 MMR redundancy 항도 이 함수와 동일한 mu-centered 공간에서 비교해야
// anisotropy(raw 코사인 포화)로 오염되지 않는다 — export해 재사용한다.
export function prepareVector(vec, mu) {
  return centerAndRenormalize(normalize(vec), mu);
}

// 인덱스에 저장된 벡터(이미 L2 정규화된 상태)를 읽어 mu 센터링까지 적용한다.
// 저장 포맷 자체는 정규화된 원벡터를 유지한다(증분 재빌드 캐시가 raw 정규화 벡터를
// 그대로 재사용하므로, mu를 저장 시점에 미리 구워넣으면 코퍼스가 바뀔 때마다 mu가
// 달라져 재사용된 캐시 벡터가 "이중 센터링"되는 문제가 생긴다). 따라서 센터링은
// 비교 시점(cosineTopK)에 인덱스·쿼리 양쪽에 동일하게 적용한다.
export function prepareRow(rows, r, dim, mu) {
  if (!mu) return rows.subarray(r * dim, (r + 1) * dim);
  const row = new Float32Array(dim);
  let n = 0;
  for (let c = 0; c < dim; c++) {
    row[c] = rows[r * dim + c] - mu[c];
    n += row[c] * row[c];
  }
  // mu와 거의 평행해 차감 후 거의 0벡터가 되면(퇴화 케이스) 원본 정규화 벡터를 유지
  if (n < 1e-12) return rows.subarray(r * dim, (r + 1) * dim);
  n = Math.sqrt(n) + 1e-9;
  for (let c = 0; c < dim; c++) row[c] /= n;
  return row;
}

export function saveIndex(vectors, meta) {
  mkdirSync(derivedDir(), { recursive: true });
  const dim = vectors.length ? vectors[0].length : 0;
  const normalized = vectors.map((v) => normalize(v));
  const flat = new Float32Array(vectors.length * dim);
  normalized.forEach((v, r) => v.forEach((x, c) => { flat[r * dim + c] = x; }));

  // 코퍼스 평균벡터(mu) — 정규화된 벡터들의 성분별 평균(T11 mean-centering용).
  const mu = new Float32Array(dim);
  if (vectors.length) {
    for (const v of normalized) for (let c = 0; c < dim; c++) mu[c] += v[c];
    for (let c = 0; c < dim; c++) mu[c] /= vectors.length;
  }

  atomicWrite(vectorsPath(), Buffer.from(flat.buffer));
  atomicWrite(metaPath(), meta.map((m) => JSON.stringify(m)).join("\n") + (meta.length ? "\n" : ""));
  atomicWrite(`${vectorsPath()}.dim`, String(dim));
  atomicWrite(`${vectorsPath()}.mu`, Buffer.from(mu.buffer));
}

export function loadIndex() {
  if (!existsSync(vectorsPath()) || !existsSync(metaPath())) return emptyIndex();
  const dim = Number(readFileSync(`${vectorsPath()}.dim`, "utf8"));
  if (!dim || Number.isNaN(dim)) return emptyIndex();

  const { meta, validRowIndices, lineCount } = parseMetaLines(readFileSync(metaPath(), "utf8"));

  const buf = readFileSync(vectorsPath());
  const expectedBytes = lineCount * dim * 4; // Float32 = 4byte
  if (buf.byteLength !== expectedBytes) {
    // vectors.bin 자체가 손상(잘림/덧붙음) — meta 라인 skip만으론 설명 안 되는 불일치.
    // Float32Array 생성 전에 먼저 걸러야 한다(길이가 4의 배수가 아니면 생성 자체가
    // RangeError를 던짐). 동기 함수라 즉시 재임베딩(네트워크 호출)은 못 하므로
    // 안전하게 빈 인덱스로 폴백하고, 호출자가 recoverIndex()로 복구하도록 유도한다.
    console.error(`[vault-downy] vectors.bin 길이 불일치 감지(기대 ${expectedBytes}B, 실제 ${buf.byteLength}B) — 빈 인덱스로 폴백, recoverIndex() 필요`);
    return { ...emptyIndex(), corrupted: true };
  }
  // Node Buffer 풀링으로 byteOffset이 4의 배수가 아닐 수 있어 slice로 복사 후 뷰 생성
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const allRows = new Float32Array(ab);

  let rows;
  if (validRowIndices.length === lineCount) {
    rows = allRows; // 손상 없음
  } else {
    // 일부 meta 라인만 손상 — 유효 행만 골라 압축하면서 정렬(행 i ↔ meta[i]) 유지
    rows = new Float32Array(validRowIndices.length * dim);
    validRowIndices.forEach((origIdx, newIdx) => {
      rows.set(allRows.subarray(origIdx * dim, (origIdx + 1) * dim), newIdx * dim);
    });
  }

  return { dim, rows, meta, mu: loadMu(dim) };
}

export function cosineTopK(queryVec, idx, k) {
  const { dim, rows, meta, mu } = idx;
  if (!dim || !meta.length) return [];
  const q = prepareVector(queryVec, mu);
  const sims = [];
  for (let r = 0; r < meta.length; r++) {
    const row = prepareRow(rows, r, dim, mu);
    let s = 0;
    for (let c = 0; c < dim; c++) s += row[c] * (q[c] || 0);
    sims.push({ i: r, score: s });
  }
  sims.sort((a, b) => b.score - a.score);
  return sims.slice(0, k);
}

export async function rebuild(notes, embedFn) {
  if (!notes.length) { saveIndex([], []); return 0; }
  // 증분: 기존 인덱스에서 id+내용(gist/verbatim) 동일 노트는 벡터 재사용, 신규/변경만 임베딩.
  // 매번 전체 재임베딩(수백 노트)이 SessionEnd를 120s+ 걸리게 하던 것 해소.
  // 재사용되는 old.rows는 "정규화만 된 raw 벡터"다(저장 포맷이 mu를 미리 굽지 않으므로
  // 코퍼스가 바뀌어 mu가 달라져도 이 캐시는 안전하게 재사용 가능 — 이중 센터링 없음).
  const old = loadIndex();
  const oldVec = new Map(); // id → {vec, gist, verbatim}
  if (old.dim) {
    for (let i = 0; i < old.meta.length; i++) {
      const m = old.meta[i];
      oldVec.set(m.id, { vec: Array.from(old.rows.subarray(i * old.dim, (i + 1) * old.dim)), gist: m.gist, verbatim: m.verbatim });
    }
  }
  const vectors = [];
  const meta = [];
  for (const n of notes) {
    const prev = oldVec.get(n.id);
    // id 일치 + gist·verbatim 불변이면 기존 벡터 재사용(임베딩 스킵)
    const vec = prev && prev.gist === n.gist && prev.verbatim === n.verbatim
      ? prev.vec
      : await embedFn(noteEmbedText(n));
    vectors.push(vec);
    meta.push({ id: n.id, path: n.path, created: n.created, modality: n.modality ?? "committed", scope: n.scope, tags: n.tags, gist: n.gist, verbatim: n.verbatim, valid_until: n.validUntil ?? null, superseded_by: n.supersededBy ?? null });
  }
  saveIndex(vectors, meta);
  return notes.length;
}

// notes/ 디렉터리를 직접 읽어 파싱한다(scripts/build-index.mjs와 동일 로직 재사용).
function readNotesFromDisk() {
  let files = [];
  try { files = readdirSync(notesDir()).filter((f) => f.endsWith(".md")); } catch { /* vault/notes 없음 — 빈 코퍼스로 취급 */ }
  const notes = [];
  for (const f of files.sort()) {
    try { notes.push(parseNote(readFileSync(join(notesDir(), f), "utf8"), join(notesDir(), f))); }
    catch (e) { console.error(`[vault-downy] 노트 파싱 실패 skip: ${f}: ${e.message}`); }
  }
  return notes;
}

// T2 파손 복구: notes/에서 전체를 다시 읽어 재임베딩 후 인덱스를 재생성한다.
// loadIndex()는 동기 함수라 네트워크 호출(임베딩)을 할 수 없어 손상 감지 시
// 빈 인덱스로만 폴백한다 — 실제 "자동 재빌드"는 이 함수를 호출해 수행한다.
export async function recoverIndex(embedFn = defaultEmbed) {
  const notes = readNotesFromDisk();
  await rebuild(notes, embedFn);
  return loadIndex();
}
