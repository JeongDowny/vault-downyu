#!/usr/bin/env node
// UserPromptSubmit — 인출·주입. 어떤 실패에도 exit 0(fail-visible).
import { embed as _embed } from "../lib/embed.mjs";
import { loadIndex, recoverIndex } from "../lib/index.mjs";
import { TOP_K } from "../lib/config.mjs";
import { buildQuery, rank, formatInjection, shouldSkipRetrieval } from "../lib/retrieve.mjs";
import { lastTurnPair } from "../lib/transcript.mjs";
import { logRetrieval } from "../lib/metrics.mjs";
import { loadRegistry, buildAliasIndex, resolveProject } from "../lib/projects.mjs";
import { redact } from "../lib/secrets.mjs";

const PROMPT_HEAD_CHARS = 200;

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

  // T7: registry는 여기서 1회 로드해 현재 project 판정과 rank()의 노트 scope 정규화에 재사용한다.
  const registry = loadRegistry();
  const aliasIndex = buildAliasIndex(registry);
  const project = ev.cwd ? resolveProject(ev.cwd, { registry, aliasIndex }) : null;
  // T9: 로그에 남길 prompt_head는 이메일/전화번호 등 PII가 섞일 수 있어 저장 redact와 동일하게 가린다.
  const promptHead = redact(prompt.slice(0, PROMPT_HEAD_CHARS));

  // T10: 순수 지시성 프롬프트는 임베딩 호출 자체를 생략(인출 스킵)
  if (shouldSkipRetrieval(prompt)) {
    logRetrieval({
      cwd: ev.cwd ?? null,
      project,
      prompt_head: promptHead,
      corpus_size: 0,
      raw_top30: [],
      candidates: [],
      injected_ids: [],
      empty: true,
    });
    return wrap("");
  }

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
    let idx = loadIndex();
    // T2 후속 배선: 손상 감지 시 notes/에서 재빌드 후 재로드. 실패하면 아래 catch에서 DEGRADED.
    if (idx.corrupted) idx = await recoverIndex(embedFn);
    const { results, raw_top30, candidates, empty } = rank(qv, idx, project, TOP_K, { registry, aliasIndex });
    logRetrieval({
      cwd: ev.cwd ?? null,
      project,
      prompt_head: promptHead,
      corpus_size: idx.meta.length,
      raw_top30,
      candidates,
      injected_ids: results.map((m) => m.id),
      empty,
    });
    return wrap(formatInjection(results));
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
