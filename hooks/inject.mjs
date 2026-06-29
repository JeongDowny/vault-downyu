#!/usr/bin/env node
// UserPromptSubmit — 인출·주입. 어떤 실패에도 exit 0(fail-visible).
import { embed as _embed } from "../lib/embed.mjs";
import { loadIndex } from "../lib/index.mjs";
import { buildQuery, rank, formatInjection } from "../lib/retrieve.mjs";
import { lastTurnPair } from "../lib/transcript.mjs";
import { logRetrieval } from "../lib/metrics.mjs";

function wrap(text) {
  const o = { hookSpecificOutput: { hookEventName: "UserPromptSubmit" } };
  if (text) o.hookSpecificOutput.additionalContext = text;
  return JSON.stringify(o);
}

export async function run(stdinText, embedFn = _embed) {
  let ev;
  try { ev = JSON.parse(stdinText || "{}"); } catch { return wrap(""); }
  const prompt = (ev.prompt || "").trim();
  if (!prompt) return wrap("");
  // 짧은/지시어성 쿼리("이거 왜?")는 지시대상이 직전 assistant 발화 → 맥락 보강.
  // 긴 쿼리는 그대로(맥락 추가 시 주제 드리프트 위험).
  const prev = [];
  if (prompt.length < 20 && ev.transcript_path) {
    try {
      const { prevAssistant } = lastTurnPair(ev.transcript_path);
      if (prevAssistant) prev.push(prevAssistant.slice(0, 300));
    } catch {}
  }
  let qv;
  try { qv = await embedFn(buildQuery(prompt, prev)); }
  catch { return wrap("[memory: DEGRADED — embedder down]"); }
  try {
    const idx = loadIndex();
    const top = rank(qv, idx, ev.cwd);
    logRetrieval({
      corpus_size: idx.meta.length,
      candidates: top.slice(0, 5).map((m) => ({ id: m.id, score: m.score })),
      injected_ids: top.map((m) => m.id),
    });
    return wrap(formatInjection(top));
  } catch { return wrap("[memory: DEGRADED — index error]"); }
}

async function main() {
  // claude/codex CLI 자식 세션에서 훅 재귀 실행 차단
  if (process.env.VAULT_DOWNY_EXTRACTING) process.exit(0);
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  process.stdout.write(await run(chunks.join("")));
  process.exit(0);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
