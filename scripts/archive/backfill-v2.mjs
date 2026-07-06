#!/usr/bin/env node
/**
 * backfill-v2.mjs — 기존 Claude 세션 트랜스크립트에서 깨끗하게 재추출.
 *
 * 반드시 staging vault에서만 실행됨(가드):
 *   VAULT_DOWNY_VAULT=/tmp/vault-v2-staging node scripts/backfill-v2.mjs
 *
 * 전체 실행은 사용자가 검수 후 직접 실행. 스크립트 자체는 비파괴적.
 */
import { readdirSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { homedir } from "node:os";
import { consolidateCandidates, loadDedupState } from "../lib/consolidate.mjs";
import { embed } from "../lib/embed.mjs";
import { extractNotes } from "../lib/extract.mjs";
import { rebuild } from "../lib/index.mjs";
import { parseNote } from "../lib/schema.mjs";
import { notesDir, derivedDir, vaultDir } from "../lib/config.mjs";

// ── 가드: staging vault만 허용 ────────────────────────────────────
const VAULT = process.env.VAULT_DOWNY_VAULT;
if (!VAULT || !VAULT.includes("staging")) {
  process.stderr.write(
    "ERROR: VAULT_DOWNY_VAULT must be set and include 'staging'.\n" +
    "  예) VAULT_DOWNY_VAULT=/tmp/vault-v2-staging node scripts/backfill-v2.mjs\n"
  );
  process.exit(1);
}

// ── 자기호출(vault-downy 추출 루프) 시그니처 ─────────────────────
const SELF_CALL_PATTERNS = [
  "미래 재사용 가치",
  "JSON만 반환",
  "CLAUDE_ADAPTER_OK",
  // PROMPT 함수 첫 줄
  "다음은 한 작업 세션에서 사용자가 한 발화 모음이다",
];

// ── 세션 파일에서 사람 발화 추출 ─────────────────────────────────
function extractHumanUtterances(filePath) {
  let raw;
  try { raw = readFileSync(filePath, "utf8"); } catch { return []; }
  const utterances = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== "user") continue;
    const msg = o.message || {};
    if (msg.role !== "user") continue;
    const c = msg.content;
    let t;
    if (typeof c === "string") {
      t = c.trim();
    } else if (Array.isArray(c)) {
      // tool_result 포함 턴은 도구 응답 — 사람 발화 아님
      if (c.some((b) => b && b.type === "tool_result")) continue;
      t = c.filter((b) => b && b.type === "text").map((b) => b.text || "").join("\n").trim();
    } else continue;

    if (!t) continue;
    if (t.startsWith("<")) continue; // XML/시스템 태그
    if (t.length < 15 || t.length > 3000) continue; // 너무 짧거나 긴 발화 (15자: "헥토로 가자" 수준 회수)
    // hook 주입·시스템 리마인더·Caveat 등 노이즈 제외
    if (/command-name:/i.test(t) || /system-reminder/i.test(t) || /^Caveat/i.test(t)) continue;
    utterances.push(t);
  }
  return utterances;
}

// ── 세션 첫 타임스탬프(created) 추출 ─────────────────────────────
function sessionCreated(filePath) {
  try {
    const raw = readFileSync(filePath, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o.timestamp) return o.timestamp;
      } catch { continue; }
    }
  } catch {}
  return new Date(0).toISOString();
}

// ── 세션 cwd 추출 (첫 user 메시지 기준) ──────────────────────────
function sessionCwd(filePath) {
  try {
    const raw = readFileSync(filePath, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o.type === "user" && o.cwd) return o.cwd;
      } catch { continue; }
    }
  } catch {}
  return null;
}

// ── ~/.claude/projects 하위 모든 .jsonl 수집 ──────────────────────
function findAllSessionFiles(baseDir) {
  const results = [];
  function walk(dir) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) { walk(full); }
      else if (e.isFile() && e.name.endsWith(".jsonl") && !e.name.startsWith("agent-")) {
        results.push(full);
      }
    }
  }
  walk(baseDir);
  return results;
}

// ── manifest: 처리 완료 세션 기록 (재개 멱등) ─────────────────────
const MANIFEST_PATH = join(derivedDir(), "processed_sessions.jsonl");

function loadProcessedSessions() {
  if (!existsSync(MANIFEST_PATH)) return new Set();
  return new Set(
    readFileSync(MANIFEST_PATH, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => { try { return JSON.parse(l).session; } catch { return null; } })
      .filter(Boolean)
  );
}

function appendManifest(sessionId, notesWritten) {
  mkdirSync(dirname(MANIFEST_PATH), { recursive: true });
  appendFileSync(
    MANIFEST_PATH,
    JSON.stringify({ ts: new Date().toISOString(), session: sessionId, notes_written: notesWritten }) + "\n"
  );
}

// ── 메인 ─────────────────────────────────────────────────────────
async function main() {
  const CLAUDE_PROJECTS = join(homedir(), ".claude", "projects");
  process.stdout.write(`vault: ${VAULT}\n`);
  process.stdout.write(`claude projects: ${CLAUDE_PROJECTS}\n\n`);

  // 세션 파일 수집
  const allFiles = findAllSessionFiles(CLAUDE_PROJECTS);
  process.stdout.write(`전체 jsonl 파일: ${allFiles.length}개 (agent-* 제외됨)\n`);

  // 유효 세션 필터링 (비LLM 기준)
  const validSessions = [];
  for (const filePath of allFiles) {
    const utterances = extractHumanUtterances(filePath);
    if (utterances.length < 1) continue; // 사람 발화 없는 세션 제외 (단일발화 세션 회수)
    // 자기호출 감지: vault-downy 자신의 추출 루프 오염 방지
    if (SELF_CALL_PATTERNS.some((p) => utterances.some((u) => u.includes(p)))) continue;
    const created = sessionCreated(filePath);
    validSessions.push({ filePath, utterances, created });
  }
  // 시간순 정렬: 옛것 먼저 → 최신이 dedup에서 우선
  validSessions.sort((a, b) => a.created.localeCompare(b.created));
  process.stdout.write(`유효 세션: ${validSessions.length}개\n\n`);

  // manifest 로드 (이미 처리된 세션 스킵)
  mkdirSync(derivedDir(), { recursive: true });
  mkdirSync(notesDir(), { recursive: true });
  const processed = loadProcessedSessions();

  // dedup state 1회 초기화 — 기존 인덱스 벡터 재사용, 재임베딩 없음 (O(n²) → O(n))
  const dedupState = await loadDedupState(embed);
  process.stdout.write(`dedup state: 기존 ${dedupState.gists.length}개 gist 로드됨 (재임베딩 없음)\n\n`);

  let sessionIdx = 0;
  let totalNotes = 0;
  for (const { filePath, utterances, created } of validSessions) {
    sessionIdx++;
    const sessionId = basename(filePath, ".jsonl");

    if (processed.has(sessionId)) {
      process.stdout.write(`[${sessionIdx}/${validSessions.length}] SKIP(이미처리) ${sessionId.slice(0, 8)}...\n`);
      continue;
    }

    const cwd = sessionCwd(filePath);
    process.stdout.write(
      `[${sessionIdx}/${validSessions.length}] ${created.slice(0, 10)} ${sessionId.slice(0, 8)}... ` +
      `(${utterances.length}발화, cwd: ${cwd ? basename(cwd) : "none"})\n`
    );

    let written = [];
    try {
      const result = await consolidateCandidates({
        candTexts: utterances,
        cwd,
        session: sessionId,
        dateOverride: created,
        origin: "user-originated",
        embedFn: embed,
        extractFn: extractNotes,
        state: dedupState, // 누적 dedup — 재임베딩 없이 O(n) 처리
      });
      written = result.written;
      totalNotes += written.length;
      process.stdout.write(`  → ${written.length}개 노트 생성\n`);
    } catch (e) {
      process.stderr.write(`  [SKIP] 추출 실패: ${e.message}\n`);
    }

    appendManifest(sessionId, written.length);
  }

  process.stdout.write(`\n처리 완료: ${sessionIdx}개 세션, 총 ${totalNotes}개 노트 생성\n`);

  // 인덱스 빌드 (전체 완료 후 1회)
  process.stdout.write("인덱스 빌드 중...\n");
  let noteFiles = [];
  try { noteFiles = readdirSync(notesDir()).filter((f) => f.endsWith(".md")); } catch {}
  const allNotes = noteFiles
    .map((f) => { try { return parseNote(readFileSync(join(notesDir(), f), "utf8"), join(notesDir(), f)); } catch { return null; } })
    .filter(Boolean);
  const indexed = await rebuild(allNotes, embed);
  process.stdout.write(`인덱스: ${indexed}개 노트\n`);
}

main().catch((e) => {
  process.stderr.write(`FATAL: ${e.stack || e}\n`);
  process.exit(1);
});
