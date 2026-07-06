// 인출·캡처 계측 로그 — fail-silent (메인 플로우에 영향 없어야 함)
import { mkdirSync, appendFileSync, existsSync, statSync, renameSync, openSync, readSync, closeSync } from "node:fs";
import { derivedDir, retrievalLogMaxBytes, retrievalLogMaxAgeDays } from "./config.mjs";
import { join } from "node:path";

// 파일 앞부분 소량만 읽어 첫 줄의 ts를 뽑는다. logRetrieval이 항상
// `{"ts":"...", ...rec}` 형태로 ts를 객체 맨 앞에 쓰므로 64바이트면 충분하다
// (뒤에 raw_top30/candidates 등 큰 배열이 붙어도 첫 줄 전체를 읽을 필요가 없다).
function firstLineAgeMs(path) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(64);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    const m = buf.toString("utf8", 0, bytesRead).match(/"ts":"([^"]+)"/);
    if (!m) return null;
    const t = new Date(m[1]).getTime();
    return Number.isNaN(t) ? null : Date.now() - t;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

// T14: retrieval.jsonl이 크기 또는 기간(첫 줄 ts 기준) 초과 시 날짜 아카이브로 롤오버하고
// 새 파일을 시작한다. capture.jsonl은 캡처 이벤트만 기록해 상대적으로 저용량이라 회전 대상에서 제외.
function rotateIfNeeded(path) {
  if (!existsSync(path)) return;
  const size = statSync(path).size;
  const ageMs = firstLineAgeMs(path);
  const tooBig = size >= retrievalLogMaxBytes();
  const tooOld = ageMs !== null && ageMs >= retrievalLogMaxAgeDays() * 24 * 60 * 60 * 1000;
  if (!tooBig && !tooOld) return;

  const base = path.replace(/\.jsonl$/, "");
  const today = new Date().toISOString().slice(0, 10);
  let archivePath = `${base}-${today}.jsonl.archive`;
  // 같은 날 이미 롤오버가 있었으면(크기 초과가 하루에 여러 번 발생) 덮어쓰지 않고 번호를 붙인다.
  let suffix = 1;
  while (existsSync(archivePath)) archivePath = `${base}-${today}-${suffix++}.jsonl.archive`;
  renameSync(path, archivePath);
}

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
    const p = join(dir, "retrieval.jsonl");
    rotateIfNeeded(p); // T14: append 전 크기/기간 체크 후 필요 시 롤오버
    appendFileSync(p, JSON.stringify({ ts: new Date().toISOString(), ...rec }) + "\n");
  } catch {}
}

export function logCapture(rec) {
  try {
    const dir = derivedDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "capture.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...rec }) + "\n");
  } catch {}
}
