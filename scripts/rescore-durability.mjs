#!/usr/bin/env node
// 기존 노트 durability 배치 재스코어 → low 자동 .trash(가역).
// 신규 캡처는 extract가 durability 판정하지만 기존 노트는 미평가 → 일회성 잔재 정리.
// verbatim N개씩 claude/codex에 묶어 판정(재추출 아님, 현 gist 보존).
//   node scripts/rescore-durability.mjs [--dry] [--batch=20]
import { readdirSync, readFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { notesDir, vaultDir, CLAUDE_CLI, CODEX_CLI } from "../lib/config.mjs";
import { parseNote } from "../lib/schema.mjs";

const DRY = process.argv.includes("--dry");
const BATCH = Number(process.argv.find((a) => a.startsWith("--batch="))?.slice(8)) || 20;

// 배치 프롬프트: 각 발화의 durability(high/low)만 JSON 배열로. 재작성·추출 없음.
function judgeBatch(items) {
  const list = items.map((it, i) => `${i}: ${it.verbatim.replace(/\s+/g, " ").slice(0, 300)}`).join("\n");
  const prompt =
`다음은 개인 메모리에 저장된 발화들이다. 각각이 "미래 다른 세션에서도 재사용될 지속 선호/결정/제약"인지(high), 아니면 그 세션 한정 일회성 작업지시·잡담인지(low) 판정하라.
- high: "앞으로 항상 X", 지속 선호/원칙/기술선택/제약
- low: "이거 해줘/다시/수정해줘" 같은 일회성 지시, 그 순간만 유효한 것
번호별로 JSON만: {"verdicts":[{"i":0,"d":"high|low"},...]}

발화:
${list}`;
  const env = { ...process.env, VAULT_DOWNY_EXTRACTING: "1" };
  const opts = { input: prompt, encoding: "utf8", timeout: 120000, maxBuffer: 10 * 1024 * 1024, env };
  let out;
  try { out = execFileSync(CLAUDE_CLI, ["-p"], opts); }
  catch { out = execFileSync(CODEX_CLI, ["exec", "-s", "read-only", "--skip-git-repo-check"], opts); }
  const m = out.match(/\{[\s\S]*\}/);
  return JSON.parse(m[0]).verdicts || [];
}

function main() {
  const files = readdirSync(notesDir()).filter((f) => f.endsWith(".md"));
  const notes = files.map((f) => {
    const p = join(notesDir(), f);
    try { const n = parseNote(readFileSync(p, "utf8"), p); n.file = f; return n; } catch { return null; }
  }).filter((n) => n && n.verbatim);

  const lowFiles = [];
  for (let i = 0; i < notes.length; i += BATCH) {
    const batch = notes.slice(i, i + BATCH);
    let verdicts;
    try { verdicts = judgeBatch(batch); } catch (e) { process.stderr.write(`배치 ${i} 실패: ${e}\n`); continue; }
    for (const v of verdicts) {
      if (v.d === "low" && batch[v.i]) lowFiles.push(batch[v.i].file);
    }
    process.stdout.write(`[${Math.min(i + BATCH, notes.length)}/${notes.length}] low 누적 ${lowFiles.length}\n`);
  }

  process.stdout.write(`\n${DRY ? "[DRY] " : ""}low 판정 ${lowFiles.length}/${notes.length}건\n`);
  lowFiles.slice(0, 15).forEach((f) => process.stdout.write(`  - ${f}\n`));
  if (!DRY && lowFiles.length) {
    mkdirSync(join(vaultDir(), ".trash"), { recursive: true });
    for (const f of lowFiles) renameSync(join(notesDir(), f), join(vaultDir(), ".trash", f));
    process.stdout.write(`→ ${lowFiles.length}건 .trash 이동. 인덱스 재빌드 필요.\n`);
  }
}
main();
