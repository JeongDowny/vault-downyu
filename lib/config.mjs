// 경로·상수 해결. vault 경로만 env override, 하드코딩 금지.
import { homedir } from "node:os";
import { join } from "node:path";

export const vaultDir = () =>
  process.env.VAULT_DOWNY_VAULT || join(homedir(), "vault-downy");
export const notesDir = () => join(vaultDir(), "notes");
export const derivedDir = () => join(vaultDir(), ".derived");
export const vectorsPath = () => join(derivedDir(), "vectors.bin");
export const metaPath = () => join(derivedDir(), "meta.jsonl");
export const candidatesPath = () => join(derivedDir(), "candidates.jsonl");
export const lockPath = () => join(derivedDir(), ".lock");

export const OLLAMA_URL = process.env.VAULT_DOWNY_OLLAMA_URL || "http://localhost:11434";
export const EMBED_MODEL = process.env.VAULT_DOWNY_EMBED_MODEL || "bge-m3";
export const EXTRACT_MODEL = process.env.VAULT_DOWNY_EXTRACT_MODEL || "qwen2.5:7b";

// CLI 경로 — env로 재정의 가능
export const CLAUDE_CLI = process.env.VAULT_DOWNY_CLAUDE_CLI || "/Users/jeongdaun/.local/bin/claude";
export const CODEX_CLI = process.env.VAULT_DOWNY_CODEX_CLI || "/usr/local/bin/codex";

/**
 * 추출 백엔드 순서를 반환한다.
 * 기본은 로컬 ollama만(외부 CLI로 노트 원문이 나가는 걸 막기 위한 opt-in 설계).
 * VAULT_DOWNY_EXTRACT_CLI=1 일 때만 기본이 "claude,codex,ollama"로 바뀐다.
 * EXTRACT_BACKENDS 환경변수는 위 기본값과 무관하게 항상 우선 적용된다.
 */
export const extractBackendNames = () => {
  const defaultBackends =
    process.env.VAULT_DOWNY_EXTRACT_CLI === "1" ? "claude,codex,ollama" : "ollama";
  return (process.env.EXTRACT_BACKENDS || defaultBackends)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
};
export const TOP_K = Number(process.env.VAULT_DOWNY_TOP_K || 3);
export const MAX_EMBED_CHARS = 6000;
export const VERBATIM_EXCERPT_CHARS = 1000;
export const INJECT_BUDGET = 1200;
export const CHEAP_SCORE_MIN = 2;
// P0: modality 축 가중 (confirmed > observed > exploring)
export const MODALITY_WEIGHT = { committed: 1.0, observed: 0.7, exploring: 0.4 };
// T10: 절대 SCORE_FLOOR(구 0.32)는 mean-centering(T11) 이후 코사인 절대 스케일이
// 바뀌어 더 이상 유효하지 않다 — 쿼리별 적응 게이트(GATE_K_SIGMA/GATE_MIN_SAMPLE)로 대체.
// 후보가 이 수 이상일 때만 mean+kσ 통계 컷을 적용한다(표본이 적으면 평균/분산이
// 왜곡돼 통계 컷이 오히려 유의미한 후보를 지운다 — 랭킹·MMR·k상한에 맡긴다).
export const GATE_MIN_SAMPLE = 8;
export const GATE_K_SIGMA = 1.0;
// T12: 표준 MMR argmax[λ·sim(q,d) − (1−λ)·max sim(d,selected)]의 관련성 가중치.
// λ=0.7 — 관련성을 다양성보다 우선하되(순수 dedup이 아니라 재랭킹이므로), 근접중복은
// 확실히 눌리도록(구 MMR_MAX_SIM=0.85 고정 컷은 사실상 무발동이었음).
export const MMR_LAMBDA = 0.7;
// durability=low 노트 자동 drop 토글 (기본 on). "0"으로 끄면 low도 keep.
export const DURABILITY_DROP = process.env.VAULT_DOWNY_DURABILITY_DROP !== "0";

// T14: retrieval.jsonl 로그 회전 — 크기 또는 기간(첫 줄 ts 기준) 초과 시 날짜 아카이브로 롤오버.
// vaultDir()처럼 함수로 둔다 — const로 두면 config.mjs가 캐시 히트된 첫 로드 시점의
// env 값에 고정돼(모듈 캐시), 이후 테스트에서 env를 바꿔도 반영되지 않는다.
export const retrievalLogMaxBytes = () => Number(process.env.VAULT_DOWNY_RETRIEVAL_LOG_MAX_BYTES || 5 * 1024 * 1024);
export const retrievalLogMaxAgeDays = () => Number(process.env.VAULT_DOWNY_RETRIEVAL_LOG_MAX_AGE_DAYS || 30);
