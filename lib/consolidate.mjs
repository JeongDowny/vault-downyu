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
import { rebuild } from "./index.mjs";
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

export async function run({ extractFn = extractNotes, embedFn = _embed } = {}) {
  return withIndexLock(async () => {
    const recs = loadAll();
    if (!recs.length) return 0;
    const count = recs.length;
    const texts = recs.map((r) => r.text).filter(Boolean);
    const cwd = (recs.find((r) => r.cwd) || {}).cwd || null;
    const session = (recs.find((r) => r.session) || {}).session || "";

    const existing = existingNotes();
    const seenNorm = new Set(existing.map((n) => norm(n.gist)));
    // 기존 gist 임베딩(코사인 dedup용)
    const seenVecs = [];
    for (const n of existing) { if (n.gist) seenVecs.push(await embedFn(n.gist)); }

    let notes;
    try { notes = await extractFn(texts, existing.map((n) => n.gist)); }
    catch { return 0; } // 추출 실패(Ollama 다운/깨진 JSON) → 후보 보존, removeFirst 안 함

    mkdirSync(notesDir(), { recursive: true });
    const written = [];
    for (const nt of notes) {
      const gist = (nt.gist || "").trim();
      if (!gist || seenNorm.has(norm(gist))) continue;
      const gv = await embedFn(gist);
      if (seenVecs.some((v) => cosine(gv, v) > 0.9)) continue; // 의미중복 스킵
      seenNorm.add(norm(gist)); seenVecs.push(gv);
      let verb = (nt.verbatim || "").trim(); if (scan(verb).length) verb = redact(verb);
      let g = gist; if (scan(g).length) g = redact(g);
      // 파일명/id = YYYYMMDD-<gist슬러그> (Obsidian 가독 + 멱등). 슬러그 충돌 시 해시 suffix.
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      let id = `${date}-${slugify(g)}`;
      if (existsSync(join(notesDir(), `${id}.md`)))
        id = `${id}-${createHash("md5").update(g).digest("hex").slice(0, 4)}`;
      const tags = JSON.stringify((nt.tags || []).map(String));
      // gist+verbatim 기반 content_hash — 동일 내용 중복 감지용
      const content_hash = createHash("sha256").update(g + (verb || "")).digest("hex").slice(0, 16);
      // 배치에 user-originated가 하나라도 있으면 user-originated, 전부 approved면 approved
      const batchOrigin = recs.some((r) => r.originHint === "user-originated")
        ? "user-originated"
        : "model-proposed-approved";
      // 결정론 modality 분류 (origin 축에서 modality 축으로 이전)
      const modality = classifyModality(verb || g, nt.modality);
      const body = `---\nid: ${id}\ncreated: ${new Date().toISOString()}\norigin: ${batchOrigin}\nmodality: ${modality}\ncontent_hash: ${content_hash}\nscope:\n${scopeLine(cwd)}\ntags: ${tags}\ntype: ${nt.type || "fact"}\nsource_session: ${session}\nsource: auto-capture\n---\n\n## verbatim\n> ${verb}\n\n## gist\n${g}\n`;
      writeFileSync(join(notesDir(), `${id}.md`), body, "utf8");
      written.push(id);
    }

    if (written.length) {
      const all = readdirSync(notesDir()).filter((f) => f.endsWith(".md"))
        .map((f) => parseNote(readFileSync(join(notesDir(), f), "utf8"), join(notesDir(), f)));
      await rebuild(all, embedFn);
      logCapture({ session, written, dedup_skipped: notes.length - written.length });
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
