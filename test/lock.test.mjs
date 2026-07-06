import { test } from "node:test";
import assert from "node:assert";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function freshVault() {
  const dir = mkdtempSync(join(tmpdir(), "vault-downy-lock-test-"));
  process.env.VAULT_DOWNY_VAULT = dir;
  return dir;
}

test("withIndexLock 기본 획득/해제 — 실행 중엔 락 파일 존재, 종료 후 제거(회귀 없음)", async () => {
  freshVault();
  delete process.env.VAULT_DOWNY_CLI_TIMEOUT_MS;
  delete process.env.VAULT_DOWNY_LOCK_MAX_RETRIES;
  delete process.env.VAULT_DOWNY_LOCK_RETRY_MS;
  const { withIndexLock } = await import("../lib/lock.mjs?" + Date.now());
  const { lockPath } = await import("../lib/config.mjs?" + Date.now());

  let sawLockDuring = false;
  const result = await withIndexLock(async () => {
    sawLockDuring = existsSync(lockPath());
    return 42;
  });

  assert.equal(result, 42);
  assert.equal(sawLockDuring, true, "실행 중에는 락 파일이 존재해야 함");
  assert.equal(existsSync(lockPath()), false, "정상 종료 후 락 파일은 제거되어야 함");
});

test("staleMs — CLI 타임아웃 상향 시 함께 커지고, 최소 130000ms를 보장", async () => {
  delete process.env.VAULT_DOWNY_CLI_TIMEOUT_MS;
  const { staleMs } = await import("../lib/lock.mjs?" + Date.now());

  // 미설정 시 기본 60000ms 기준 → 60000*2+10000=130000, floor(130000)와 동일
  assert.equal(staleMs(), 130000);

  // 기준보다 작은 타임아웃은 최소치로 클램프
  process.env.VAULT_DOWNY_CLI_TIMEOUT_MS = "5000";
  assert.equal(staleMs(), 130000);

  // 타임아웃이 커지면 stale 판정 기준도 같이 커짐(락 오판 회수 방지)
  process.env.VAULT_DOWNY_CLI_TIMEOUT_MS = "100000";
  assert.equal(staleMs(), 210000);

  delete process.env.VAULT_DOWNY_CLI_TIMEOUT_MS;
});

test("무락 폴백 진입 시 console.warn으로 경고하고 fn은 정상 실행됨(fail-visible)", async () => {
  const dir = freshVault();
  process.env.VAULT_DOWNY_LOCK_MAX_RETRIES = "1";
  process.env.VAULT_DOWNY_LOCK_RETRY_MS = "5";
  const { withIndexLock } = await import("../lib/lock.mjs?" + Date.now());
  const { lockPath, derivedDir } = await import("../lib/config.mjs?" + Date.now());

  // 이미 락이 잡혀 있는 상황을 시뮬레이션(방금 생성 = stale 아님) → 재시도 내내 실패
  mkdirSync(derivedDir(), { recursive: true });
  writeFileSync(lockPath(), "");

  const warnCalls = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnCalls.push(args.join(" "));
  let result;
  try {
    result = await withIndexLock(async () => "fallback-ran");
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(result, "fallback-ran", "락을 못 잡아도 폴백으로 fn은 실행되어야 함");
  assert.equal(warnCalls.length, 1, "폴백 진입 시 경고가 정확히 1회 출력되어야 함");
  assert.match(warnCalls[0], /lock/i);

  delete process.env.VAULT_DOWNY_LOCK_MAX_RETRIES;
  delete process.env.VAULT_DOWNY_LOCK_RETRY_MS;
});
