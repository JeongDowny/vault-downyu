import { execFileSync } from "node:child_process";
import { existsSync, statSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { vaultDir } from "./config.mjs";

// 백업 대상: iCloud Drive(오프사이트). 평문 코드호스팅(GitHub) 대신 로컬 번들로
// 개인 업무정보 exfil 면을 줄이면서 디스크 단일점 제거.
export function backupDir() {
  return (
    process.env.VAULT_DOWNY_BACKUP_DIR ||
    join(homedir(), "Library", "Mobile Documents", "com~apple~CloudDocs", "vault-downy-backup")
  );
}
const THROTTLE_MS = 24 * 3600 * 1000;

// git bundle로 전체 history를 단일 파일로 떠 iCloud에 저장. clone <bundle>로 복구.
// best-effort: git/디렉터리 문제 시 조용히 false. 24h 스로틀(번들 mtime 기반, 무상태).
export function backup({ force = false } = {}) {
  try {
    const dir = backupDir();
    const bundle = join(dir, "vault-downy.bundle");
    if (!force && existsSync(bundle) && Date.now() - statSync(bundle).mtimeMs < THROTTLE_MS) {
      return false; // 최근 백업 있음 → 스킵
    }
    mkdirSync(dir, { recursive: true });
    // 임시 파일로 떠서 검증 후 교체(부분 실패 시 기존 백업 보존)
    const tmp = bundle + ".tmp";
    execFileSync("git", ["-C", vaultDir(), "bundle", "create", tmp, "--all"], { stdio: "ignore" });
    execFileSync("git", ["-C", vaultDir(), "bundle", "verify", tmp], { stdio: "ignore" });
    execFileSync("mv", ["-f", tmp, bundle], { stdio: "ignore" });
    return true;
  } catch {
    return false; // git 없음/커밋 없음/디스크 문제 → 백업 생략(다음 기회에)
  }
}
