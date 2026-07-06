import { test } from "node:test";
import assert from "node:assert";
import { homedir } from "node:os";
import { join } from "node:path";

test("vaultDir 기본값", async () => {
  delete process.env.VAULT_DOWNY_VAULT;
  const { vaultDir } = await import("../lib/config.mjs?" + Date.now());
  assert.equal(vaultDir(), join(homedir(), "vault-downy"));
});

test("vaultDir env override + 파생 경로", async () => {
  process.env.VAULT_DOWNY_VAULT = "/tmp/vd";
  const c = await import("../lib/config.mjs?" + Date.now());
  assert.equal(c.vaultDir(), "/tmp/vd");
  assert.equal(c.notesDir(), "/tmp/vd/notes");
  assert.equal(c.vectorsPath(), "/tmp/vd/.derived/vectors.bin");
  assert.equal(c.TOP_K, 3);
});

test("extractBackendNames 기본값 — VAULT_DOWNY_EXTRACT_CLI 미설정 시 ollama만", async () => {
  delete process.env.VAULT_DOWNY_EXTRACT_CLI;
  delete process.env.EXTRACT_BACKENDS;
  const { extractBackendNames } = await import("../lib/config.mjs?" + Date.now());
  assert.deepEqual(extractBackendNames(), ["ollama"]);
});

test("extractBackendNames — VAULT_DOWNY_EXTRACT_CLI=0 이어도 ollama만(opt-in 아님)", async () => {
  process.env.VAULT_DOWNY_EXTRACT_CLI = "0";
  delete process.env.EXTRACT_BACKENDS;
  const { extractBackendNames } = await import("../lib/config.mjs?" + Date.now());
  assert.deepEqual(extractBackendNames(), ["ollama"]);
  delete process.env.VAULT_DOWNY_EXTRACT_CLI;
});

test("extractBackendNames — VAULT_DOWNY_EXTRACT_CLI=1 이면 claude,codex,ollama 순", async () => {
  process.env.VAULT_DOWNY_EXTRACT_CLI = "1";
  delete process.env.EXTRACT_BACKENDS;
  const { extractBackendNames } = await import("../lib/config.mjs?" + Date.now());
  assert.deepEqual(extractBackendNames(), ["claude", "codex", "ollama"]);
  delete process.env.VAULT_DOWNY_EXTRACT_CLI;
});

test("extractBackendNames — EXTRACT_BACKENDS가 기본값보다 우선", async () => {
  delete process.env.VAULT_DOWNY_EXTRACT_CLI;
  process.env.EXTRACT_BACKENDS = "codex, ollama";
  const { extractBackendNames } = await import("../lib/config.mjs?" + Date.now());
  assert.deepEqual(extractBackendNames(), ["codex", "ollama"]);
  delete process.env.EXTRACT_BACKENDS;
});
