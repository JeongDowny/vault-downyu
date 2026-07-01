#!/usr/bin/env node
// SessionEnd — 후보 정제·저장. fail-open.
// consolidate는 claude 추출 + 임베딩으로 수십초~120s+ 걸려 훅 타임아웃(120s)을
// 넘겨 "Hook cancelled"가 났음 → detached 백그라운드로 분리(세션 종료 즉시 반환).
// consolidate는 자체 락(withIndexLock)으로 SessionStart 백필과 동시성 안전.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
async function main() {
  // claude/codex CLI 자식 세션에서 훅 재귀 실행 차단
  if (process.env.VAULT_DOWNY_EXTRACTING) process.exit(0);
  for await (const _ of process.stdin) {}
  try {
    const runner = fileURLToPath(new URL("../scripts/consolidate-once.mjs", import.meta.url));
    spawn(process.execPath, [runner], { detached: true, stdio: "ignore" }).unref();
  } catch (e) { process.stderr.write(`consolidate: ${e}\n`); }
  process.exit(0);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
