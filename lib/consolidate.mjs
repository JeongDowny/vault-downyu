import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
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
import { rebuild, loadIndex } from "./index.mjs";
import { slugify } from "./slug.mjs";
import { backup } from "./backup.mjs";
import { classifyModality } from "./modality.mjs";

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
 * @param {string} [opts.origin] - "user-originated" | "model-proposed-approved"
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
  origin = "user-originated",
  embedFn = _embed,
  extractFn = extractNotes,
  state = null,
}) {
  let seenNorm, seenVecs, gists;

  if (state) {
    // state 있으면 재로드·재임베딩 없이 그대로 사용 — O(n) 경로
    seenNorm = state.seenNorm;
    seenVecs = state.seenVecs;
    gists = state.gists;
  } else {
    // state 없으면 기존 동작 유지 — 라이브 run() 하위호환
    const existing = existingNotes();
    seenNorm = new Set(existing.map((n) => norm(n.gist)));
    // 기존 gist 임베딩(코사인 dedup용)
    seenVecs = [];
    for (const n of existing) { if (n.gist) seenVecs.push(await embedFn(n.gist)); }
    gists = existing.map((n) => n.gist);
  }

  // 추출 실패 시 throw — 후보 보존 여부는 호출자에게 위임
  const notes = await extractFn(candTexts, gists);

  mkdirSync(notesDir(), { recursive: true });
  const written = [];
  const dateObj = dateOverride ? new Date(dateOverride) : new Date();
  const date = dateObj.toISOString().slice(0, 10).replace(/-/g, "");
  const createdIso = dateObj.toISOString();

  for (const nt of notes) {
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
    const body = `---\nid: ${id}\ncreated: ${createdIso}\norigin: ${origin}\nmodality: ${modality}\ncontent_hash: ${content_hash}\nscope:\n${scopeLine(cwd)}\ntags: ${tags}\ntype: ${nt.type || "fact"}\nsource_session: ${session}\nsource: auto-capture\n---\n\n## verbatim\n> ${verb}\n\n## gist\n${g}\n`;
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
    // 배치에 user-originated가 하나라도 있으면 user-originated, 전부 approved면 approved
    const batchOrigin = recs.some((r) => r.originHint === "user-originated")
      ? "user-originated"
      : "model-proposed-approved";

    let result;
    try {
      // 인덱스 벡터 재사용 state로 dedup 재임베딩 스킵(SessionEnd 속도 — 전체 재임베딩 회피)
      const state = await loadDedupState(embedFn);
      result = await consolidateCandidates({
        candTexts: texts,
        cwd,
        session,
        dateOverride: null, // 라이브 run: 현재 시각 사용
        origin: batchOrigin,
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
  const { dim, rows, meta } = loadIndex();
  if (!dim || !meta.length) return { seenNorm: new Set(), seenVecs: [], gists: [] };
  const seenNorm = new Set();
  const seenVecs = [];
  const gists = [];
  for (let i = 0; i < meta.length; i++) {
    const gist = meta[i].gist;
    if (!gist) continue;
    seenNorm.add(norm(gist));
    gists.push(gist);
    // 인덱스 벡터는 saveIndex에서 이미 정규화됨 — 재임베딩 없이 직접 사용
    seenVecs.push(Array.from(rows.subarray(i * dim, (i + 1) * dim)));
  }
  return { seenNorm, seenVecs, gists };
}
