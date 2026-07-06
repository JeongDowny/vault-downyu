import { mkdirSync, openSync, closeSync, rmSync, existsSync, statSync } from "node:fs";
import { derivedDir, lockPath } from "./config.mjs";

// stale 판정 기준을 CLI 타임아웃에 연동 — CLI 타임아웃이 늘어나면 실행 중인 락을
// stale로 오판해 회수하는 사고를 막기 위해 (타임아웃*2 + 여유 10s) 이상을 보장한다.
export const staleMs = () =>
  Math.max(130000, (Number(process.env.VAULT_DOWNY_CLI_TIMEOUT_MS) || 60000) * 2 + 10000);

// 재시도 횟수/간격 — 테스트에서 빠르게 폴백 경로를 검증할 수 있도록 env로 축소 가능.
// 기본값은 기존 동작(600회 * 200ms)과 동일해 프로덕션 회귀는 없다.
const MAX_RETRIES = Number(process.env.VAULT_DOWNY_LOCK_MAX_RETRIES || 600);
const RETRY_DELAY_MS = Number(process.env.VAULT_DOWNY_LOCK_RETRY_MS || 200);

export async function withIndexLock(fn) {
  mkdirSync(derivedDir(), { recursive: true });
  const p = lockPath();
  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      const fd = openSync(p, "wx"); // O_EXCL
      closeSync(fd);
      try { return await fn(); }
      finally { try { rmSync(p); } catch {} }
    } catch (e) {
      if (existsSync(p)) {
        try { if (Date.now() - statSync(p).mtimeMs > staleMs()) { rmSync(p); continue; } } catch {}
      }
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }
  // 락 못 잡으면 그냥 실행(데드락 회피, 최후수단) — 동시 쓰기 위험이 있으니 침묵하지 않는다.
  console.warn("[vault-downy] index lock 획득 실패 — 락 없이 진행합니다 (동시 쓰기 위험)");
  return await fn();
}
