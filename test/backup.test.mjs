import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("backupDir: 환경변수 우선", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  process.env.VAULT_DOWNY_BACKUP_DIR = dir;
  const { backupDir } = await import("../lib/backup.mjs");
  assert.equal(backupDir(), dir);
  delete process.env.VAULT_DOWNY_BACKUP_DIR;
});

test("backup: 최근 번들 있으면 스로틀로 스킵(false)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  // 방금 만든 번들 파일(mtime=now) → 24h 스로틀로 스킵돼야
  writeFileSync(join(dir, "vault-downy.bundle"), "dummy");
  process.env.VAULT_DOWNY_BACKUP_DIR = dir;
  const { backup } = await import("../lib/backup.mjs");
  assert.equal(backup(), false, "최근 백업 있으면 스킵");
  delete process.env.VAULT_DOWNY_BACKUP_DIR;
});
