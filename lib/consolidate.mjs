import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { notesDir, vaultDir } from "./config.mjs";
import { logCapture } from "./metrics.mjs";
import { loadAll, removeFirst } from "./candidates.mjs";
import { extractNotes } from "./extract.mjs";
import { scan, redact } from "./secrets.mjs";
import { withIndexLock } from "./lock.mjs";
import { embed as _embed } from "./embed.mjs";
import { parseNote } from "./schema.mjs";
import { rebuild, loadIndex, recoverIndex } from "./index.mjs";
import { resolveProject } from "./projects.mjs";
import { slugify } from "./slug.mjs";
import { backup } from "./backup.mjs";
import { classifyModality } from "./modality.mjs";

// T14: 세션당 consolidate가 새로 쓰는 노트 수 상한. 한 세션에서 비정상적으로 많은
// 후보가 추출돼도 무한정 노트가 쌓이지 않도록 방어(오버런은 다음 세션으로 넘기지
// 않고 버려짐 — 예산 상향이 필요하면 env로 조정).
const BUDGET_PER_SESSION = Number(process.env.VAULT_DOWNY_CONSOLIDATE_BUDGET) || 20;
// T13: 같은 project + 이 값 초과 코사인이면 supersede 후보(자동 확정은 안 함).
const SUPERSEDE_SIM_THRESHOLD = 0.6;
// T14 GC(90일+0회 인출 노트 정리)는 보류 — retrieval.jsonl(T9) 계측이 실제로 쌓여
// "0회 인출" 판정을 신뢰할 만큼 축적된 뒤에 별도 작업으로 진행한다. 여기서는 미구현.

const norm = (s) => s.toLowerCase().replace(/\s+/g, "").slice(0, 40);
function cosine(a, b) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return d / (Math.sqrt(na) * Math.sqrt(nb) + 1e-9);
}
function scopeLine(cwd) {
  if (cwd) { const p = basename(cwd.replace(/\/+$/, "")); if (p) return `  project: ${p}`; }
  return "  domain: general";
}
function existingNotes() {
  let files = [];
  try { files = readdirSync(notesDir()).filter((f) => f.endsWith(".md")); } catch { return []; }
  return files.map((f) => { try { return parseNote(readFileSync(join(notesDir(), f), "utf8"), join(notesDir(), f)); } catch { return null; } }).filter(Boolean);
}

// ── T13: supersede 후보 큐 ──────────────────────────────────────
const supersedeQueuePath = () => join(homedir(), ".claude", "vault-downy", "supersede-queue.jsonl");

/**
 * supersede 후보를 확인 큐에 append한다. 자동 확정은 하지 않는다 — /vault-review 등
 * 사람이 확인하는 경로에서 markSuperseded()를 호출해야 실제로 확정된다.
 * @param {{new_id: string, candidate_old_id: string, score: number}} rec
 */
function appendSupersedeCandidate(rec) {
  const dir = dirname(supersedeQueuePath());
  mkdirSync(dir, { recursive: true });
  appendFileSync(supersedeQueuePath(), JSON.stringify({ ...rec, at: new Date().toISOString() }) + "\n");
}

/**
 * 과거 노트를 supersede 확정 처리한다 — frontmatter에 superseded_by를 기록/갱신한다.
 * 자동 호출 금지: 확인 큐(supersede-queue.jsonl)를 사람이(또는 /vault-review가) 검토한
 * 뒤에만 호출해야 한다.
 * @param {string} oldNotePath
 * @param {string} newId
 */
export function markSuperseded(oldNotePath, newId) {
  const text = readFileSync(oldNotePath, "utf8");
  const field = /^superseded_by:.*$/m;
  const updated = field.test(text)
    ? text.replace(field, `superseded_by: ${newId}`)
    : text.replace(/\n---\n/, `\nsuperseded_by: ${newId}\n---\n`);
  writeFileSync(oldNotePath, updated, "utf8");
}

/**
 * 후보 텍스트를 받아 노트 파일을 쓰는 공유 코어 함수.
 * run()과 backfill-v2 양쪽에서 재사용. hardening 전체 포함:
 * secret redact, classifyModality, content_hash, slugify, cosine0.9 dedup, grounding.
 *
 * @param {object} opts
 * @param {string[]} opts.candTexts - 후보 발화 배열
 * @param {string|null} [opts.cwd] - 세션 작업 디렉토리
 * @param {string} [opts.session] - 세션 ID (source_session 필드에 기록)
 * @param {Date|string|null} [opts.dateOverride] - note id/created 날짜. null이면 현재 시각.
 *   멱등성 보장: 세션 created를 지정하면 재실행 시 동일 날짜 기반 id 생성.
 * @param {Function} [opts.embedFn]
 * @param {Function} [opts.extractFn]
 * @returns {Promise<{written: string[], total: number}>}
 * @throws 추출 실패 시 — 후보 보존 여부는 호출자가 결정
 */
export async function consolidateCandidates({
  candTexts,
  cwd = null,
  session = "",
  dateOverride = null,
  embedFn = _embed,
  extractFn = extractNotes,
  state = null,
}) {
  let seenNorm, seenVecs, gists, metas;

  if (state) {
    // state 있으면 재로드·재임베딩 없이 그대로 사용 — O(n) 경로
    seenNorm = state.seenNorm;
    seenVecs = state.seenVecs;
    gists = state.gists;
    metas = state.metas || []; // T13 탐지용. 옛 테스트가 만든 state엔 없을 수 있어 폴백.
  } else {
    // state 없으면 기존 동작 유지 — 라이브 run() 하위호환
    const existing = existingNotes();
    seenNorm = new Set(existing.map((n) => norm(n.gist)));
    // 기존 gist 임베딩(코사인 dedup용). metas는 seenVecs와 같은 조건(gist 존재)으로만
    // push해 인덱스 정렬을 유지한다(T13 supersede 탐지가 metas[i]<->seenVecs[i] 대응에 의존).
    seenVecs = [];
    metas = [];
    for (const n of existing) { if (n.gist) { seenVecs.push(await embedFn(n.gist)); metas.push(n); } }
    gists = existing.map((n) => n.gist);
  }
  // supersede 비교는 "이번 호출 시작 시점의 과거 노트"까지만 대상으로 한다.
  // 이번 루프에서 새로 쓴 노트의 벡터도 seenVecs에 계속 push되지만 metas는 늘어나지
  // 않으므로, 아래에서 반드시 origExistingCount(=metas.length)로 상한을 건다.
  const origExistingCount = metas.length;

  // 추출 실패 시 throw — 후보 보존 여부는 호출자에게 위임
  const notes = await extractFn(candTexts, gists);

  mkdirSync(notesDir(), { recursive: true });
  const written = [];
  const dateObj = dateOverride ? new Date(dateOverride) : new Date();
  const date = dateObj.toISOString().slice(0, 10).replace(/-/g, "");
  const createdIso = dateObj.toISOString();
  // T13: cwd가 있어야 canonical project를 신뢰 있게 매길 수 있다 — 없으면 탐지 스킵.
  const newProjectCanonical = cwd ? resolveProject(cwd) : null;

  for (const nt of notes) {
    if (written.length >= BUDGET_PER_SESSION) break; // T14: 세션당 예산 상한
    const gist = (nt.gist || "").trim();
    if (!gist || seenNorm.has(norm(gist))) continue;
    const gv = await embedFn(gist);
    if (seenVecs.some((v) => cosine(gv, v) > 0.9)) continue; // 의미중복 스킵
    seenNorm.add(norm(gist)); seenVecs.push(gv); gists.push(gist);
    let verb = (nt.verbatim || "").trim(); if (scan(verb).length) verb = redact(verb);
    let g = gist; if (scan(g).length) g = redact(g);
    // 파일명/id = YYYYMMDD-<gist슬러그>. dateOverride로 멱등 날짜 지정 가능.
    let id = `${date}-${slugify(g)}`;
    if (existsSync(join(notesDir(), `${id}.md`)))
      id = `${id}-${createHash("md5").update(g).digest("hex").slice(0, 4)}`;
    const tags = JSON.stringify((nt.tags || []).map(String));
    // gist+verbatim 기반 content_hash — 동일 내용 중복 감지용
    const content_hash = createHash("sha256").update(g + (verb || "")).digest("hex").slice(0, 16);
    // 결정론 modality 분류
    const modality = classifyModality(verb || g, nt.modality);

    // T13: 동일 canonical project + 과거 committed 노트 중 코사인 최댓값이 임계 초과면
    // supersede 후보로 큐에 기록한다(자동 확정 금지 — markSuperseded는 별도 확인 경로 전용).
    if (modality === "committed" && newProjectCanonical) {
      let best = null;
      for (let i = 0; i < origExistingCount; i++) {
        const old = metas[i];
        if (!old || old.supersededBy) continue;
        if ((old.modality || "committed") !== "committed") continue;
        const oldLabel = old.scope && old.scope.project;
        if (!oldLabel || resolveProject(oldLabel) !== newProjectCanonical) continue;
        const score = cosine(gv, seenVecs[i]);
        if (score > SUPERSEDE_SIM_THRESHOLD && (!best || score > best.score)) best = { id: old.id, score };
      }
      if (best) appendSupersedeCandidate({ new_id: id, candidate_old_id: best.id, score: best.score });
    }

    const body = `---\nid: ${id}\ncreated: ${createdIso}\nmodality: ${modality}\ncontent_hash: ${content_hash}\nscope:\n${scopeLine(cwd)}\ntags: ${tags}\nsource_session: ${session}\nsource: auto-capture\n---\n\n## verbatim\n> ${verb}\n\n## gist\n${g}\n`;
    writeFileSync(join(notesDir(), `${id}.md`), body, "utf8");
    written.push(id);
  }

  return { written, total: notes.length };
}

export async function run({ extractFn = extractNotes, embedFn = _embed } = {}) {
  return withIndexLock(async () => {
    const recs = loadAll();
    if (!recs.length) return 0;
    const count = recs.length;
    const texts = recs.map((r) => r.text).filter(Boolean);
    const cwd = (recs.find((r) => r.cwd) || {}).cwd || null;
    const session = (recs.find((r) => r.session) || {}).session || "";

    let result;
    try {
      // 인덱스 벡터 재사용 state로 dedup 재임베딩 스킵(SessionEnd 속도 — 전체 재임베딩 회피)
      const state = await loadDedupState(embedFn);
      result = await consolidateCandidates({
        candTexts: texts,
        cwd,
        session,
        dateOverride: null, // 라이브 run: 현재 시각 사용
        embedFn,
        extractFn,
        state,
      });
    } catch {
      return 0; // 추출 실패(Ollama 다운/깨진 JSON) → 후보 보존, removeFirst 안 함
    }

    const { written, total } = result;
    if (written.length) {
      const all = readdirSync(notesDir()).filter((f) => f.endsWith(".md"))
        .map((f) => { try { return parseNote(readFileSync(join(notesDir(), f), "utf8"), join(notesDir(), f)); } catch { return null; } }).filter(Boolean);
      await rebuild(all, embedFn);
      logCapture({ session, written, dedup_skipped: total - written.length });
      try {
        execFileSync("git", ["-C", vaultDir(), "add", "-A"], { stdio: "ignore" });
        execFileSync("git", ["-C", vaultDir(), "commit", "-m", `auto: 메모리 ${written.length}건`], { stdio: "ignore" });
      } catch {} // git 없거나 변경없음 → 무시
      backup(); // 24h 스로틀 오프사이트 백업(iCloud 번들), best-effort
    }
    removeFirst(count); // 처리한 만큼만 제거(처리 중 append 보존)
    return written.length;
  });
}

/**
 * 인덱스(loadIndex)에서 기존 벡터를 **재임베딩 없이** 읽어 dedup state를 구성한다.
 * backfill 같은 연속 호출에서 O(n²) → O(n)으로 줄이는 핵심.
 *
 * @param {Function} [_embedFn] - API 대칭을 위한 파라미터. 실제로 호출되지 않음.
 * @returns {Promise<{seenNorm: Set, seenVecs: number[][], gists: string[]}>}
 */
export async function loadDedupState(_embedFn = _embed) {
  let idx = loadIndex();
  if (idx.corrupted) {
    // T2 복구 배선: loadIndex()는 동기라 손상 감지만 하고 빈 인덱스로 폴백해뒀다.
    // 여기서 실제 재임베딩 복구(recoverIndex)를 수행한다. 복구 자체가 실패하면(예:
    // 임베딩 백엔드 다운) dedup state 없이 진행하는 대신 에러를 던져 안전 중단한다 —
    // run()의 기존 try/catch가 이를 잡아 후보를 보존한 채 0을 반환한다.
    try {
      idx = await recoverIndex(_embedFn);
    } catch (e) {
      console.error(`[vault-downy] 인덱스 복구 실패 — consolidate 중단: ${e.message}`);
      throw e;
    }
  }
  const { dim, rows, meta } = idx;
  if (!dim || !meta.length) return { seenNorm: new Set(), seenVecs: [], gists: [], metas: [] };
  const seenNorm = new Set();
  const seenVecs = [];
  const gists = [];
  const metas = [];
  for (let i = 0; i < meta.length; i++) {
    const gist = meta[i].gist;
    if (!gist) continue;
    seenNorm.add(norm(gist));
    gists.push(gist);
    // 인덱스 벡터는 saveIndex에서 이미 정규화됨 — 재임베딩 없이 직접 사용
    seenVecs.push(Array.from(rows.subarray(i * dim, (i + 1) * dim)));
    // T13 탐지용. 인덱스 meta는 superseded_by(snake_case)로 저장돼 있어
    // existingNotes() 경로(schema.parseNote, camelCase)와 필드명을 통일해둔다.
    metas.push({ id: meta[i].id, scope: meta[i].scope, modality: meta[i].modality, supersededBy: meta[i].superseded_by ?? null });
  }
  return { seenNorm, seenVecs, gists, metas };
}
