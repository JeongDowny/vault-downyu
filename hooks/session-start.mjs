#!/usr/bin/env node
// SessionStart — 크래시 후보 백필 + 헬스 1줄. fail-open.
import { loadAll } from "../lib/candidates.mjs";
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { notesDir } from "../lib/config.mjs";

export async function run(stdinText) {
  let msg = "";
  // 크래시 후보가 있으면 백필 — 단 detached 백그라운드로(CLI 추출이 수초~수십초라
  // 동기 await 시 새 세션 시작이 블로킹됨). consolidate는 자체 락으로 동시성 안전.
  try {
    if (loadAll().length) {
      const runner = fileURLToPath(new URL("../scripts/consolidate-once.mjs", import.meta.url));
      spawn(process.execPath, [runner], { detached: true, stdio: "ignore" }).unref();
      msg = "[memory] 이전 세션 후보 백그라운드 정리 중";
    }
  } catch (e) { process.stderr.write(`session-start: ${e}\n`); }

  // 보유 노트 수를 세어 리뷰 안내 포함
  let noteCount = 0;
  try { noteCount = readdirSync(notesDir()).filter((f) => f.endsWith(".md")).length; } catch {}
  const noteMsg = noteCount > 0 ? `[memory] 노트 ${noteCount}개. /vault-review 로 최근 항목 검토 가능.` : "";

  const finalMsg = [msg, noteMsg].filter(Boolean).join(" ");
  const o = { hookSpecificOutput: { hookEventName: "SessionStart" } };
  if (finalMsg) o.hookSpecificOutput.additionalContext = finalMsg;
  return JSON.stringify(o);
}
async function main() {
  // claude/codex CLI 자식 세션에서 훅 재귀 실행 차단
  if (process.env.VAULT_DOWNY_EXTRACTING) process.exit(0);
  const c = []; for await (const x of process.stdin) c.push(x); process.stdout.write(await run(c.join(""))); process.exit(0);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
