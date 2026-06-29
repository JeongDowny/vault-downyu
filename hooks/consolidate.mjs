#!/usr/bin/env node
// SessionEnd — 후보 정제·저장. fail-open.
import { run as _run } from "../lib/consolidate.mjs";
export async function runHook() { try { return await _run(); } catch (e) { process.stderr.write(`consolidate: ${e}\n`); return 0; } }
async function main() {
  // claude/codex CLI 자식 세션에서 훅 재귀 실행 차단
  if (process.env.VAULT_DOWNY_EXTRACTING) process.exit(0);
  for await (const _ of process.stdin) {} await runHook(); process.exit(0);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
