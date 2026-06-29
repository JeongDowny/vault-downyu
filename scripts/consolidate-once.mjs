#!/usr/bin/env node
// SessionStart 크래시 백필용 — consolidate를 1회 실행하고 종료.
// session-start 훅이 이 스크립트를 detached로 띄워 새 세션 시작을 블로킹하지 않게 한다.
// (CLI 추출 백엔드가 수초~수십초 걸리므로 동기 await 금지.)
import { run } from "../lib/consolidate.mjs";
run().catch((e) => process.stderr.write(`consolidate-once: ${e}\n`));
