#!/usr/bin/env node
// 수동 백업 — vault 전체 history를 iCloud Drive에 git bundle로 저장.
// 복구: git clone <bundle경로> <대상>
import { backup, backupDir } from "../lib/backup.mjs";
const ok = backup({ force: true });
process.stdout.write(ok ? `백업 완료 → ${backupDir()}/vault-downy.bundle\n` : "백업 실패(git/디스크 확인)\n");
process.exit(ok ? 0 : 1);
