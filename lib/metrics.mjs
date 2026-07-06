// 인출·캡처 계측 로그 — fail-silent (메인 플로우에 영향 없어야 함)
import { mkdirSync, appendFileSync } from "node:fs";
import { derivedDir } from "./config.mjs";
import { join } from "node:path";

/**
 * retrieval.jsonl 한 줄 스키마(호출자=hooks/inject.mjs가 채움. 이 함수는 그대로 append만 함):
 *   ts, corpus_size, injected_ids: string[] (기존)
 *   cwd, project, prompt_head(≤200자, redact 적용), empty: boolean (T9)
 *   raw_top30: {id,raw}[] — floor/게이트 이전 top-30 원본 코사인 분포
 *   candidates: {id,raw,weighted}[] — 게이트·필터 통과 후 MMR 이전 풀(원본/가중 점수 분리)
 */
export function logRetrieval(rec) {
  try {
    const dir = derivedDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "retrieval.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...rec }) + "\n");
  } catch {}
}

export function logCapture(rec) {
  try {
    const dir = derivedDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "capture.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...rec }) + "\n");
  } catch {}
}
