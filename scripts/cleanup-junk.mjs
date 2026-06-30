#!/usr/bin/env node
/**
 * scripts/cleanup-junk.mjs — 출처-junk 노트를 .trash/ 로 이동 (가역)
 *
 * 결정론 출처 기준만 사용. 의미적 판단 없음(LLM 없음, deps-0).
 *
 * 판별 기준:
 *   verbatim 블록이 "Base directory for this skill:" 로 시작 &&
 *   실질 내용이 거의 없음(prefix 제거 후 200자 미만).
 *   — prefix 뒤에 사용자 실질 내용이 긴 노트는 보존.
 *
 * 사용:
 *   node scripts/cleanup-junk.mjs --dry    # 대상 목록 출력만 (실제 이동 없음)
 *   node scripts/cleanup-junk.mjs          # .trash/ 로 이동 (삭제 아님)
 */

import { readdirSync, readFileSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { notesDir, vaultDir } from "../lib/config.mjs";

const SKILL_PREFIX = "Base directory for this skill:";
// prefix 제거 후 남는 내용이 이 길이 미만이면 실질 내용 없음으로 판단
const CONTENT_THRESHOLD = 200;

/**
 * 노트 파일에서 verbatim 블록 텍스트를 추출한다.
 * `## verbatim\n> ` 아래 인용 블록을 multi-line 지원으로 파싱.
 */
function extractVerbatim(content) {
  const match = content.match(/##\s+verbatim\s*\n([\s\S]*?)(?:\n##|$)/);
  if (!match) return "";
  // "> " 인용 접두사 제거
  return match[1]
    .split("\n")
    .map((l) => (l.startsWith("> ") ? l.slice(2) : l.startsWith(">") ? l.slice(1) : l))
    .join("\n")
    .trim();
}

/**
 * verbatim이 스킬 주입 봉투인지 판별.
 * prefix로 시작 && prefix 제거 후 실질 내용이 CONTENT_THRESHOLD자 미만.
 */
function isSkillJunk(verbatim) {
  if (!verbatim.startsWith(SKILL_PREFIX)) return false;
  const afterPrefix = verbatim.slice(SKILL_PREFIX.length).trim();
  // 첫 줄(경로)을 제거하고 남은 실질 내용 길이 측정
  const lines = afterPrefix.split("\n");
  const substantialContent = lines.slice(1).join("\n").trim();
  return substantialContent.length < CONTENT_THRESHOLD;
}

async function main() {
  const isDry = process.argv.includes("--dry");
  const notes = notesDir();
  const trash = join(vaultDir(), ".trash");

  let files;
  try {
    files = readdirSync(notes).filter((f) => f.endsWith(".md"));
  } catch {
    console.error(`notes 디렉터리 읽기 실패: ${notes}`);
    process.exit(1);
  }

  const targets = [];
  for (const fname of files) {
    const fpath = join(notes, fname);
    let content;
    try { content = readFileSync(fpath, "utf8"); } catch { continue; }
    const verbatim = extractVerbatim(content);
    if (isSkillJunk(verbatim)) {
      targets.push({ fname, fpath, verbatim: verbatim.slice(0, 120) });
    }
  }

  if (targets.length === 0) {
    console.log("출처-junk 노트 없음.");
    return;
  }

  if (isDry) {
    console.log(`[dry] 출처-junk ${targets.length}건 발견 (실제 이동 없음):`);
    for (const { fname, verbatim } of targets) {
      console.log(`  - ${fname}`);
      console.log(`    verbatim 앞부분: ${verbatim.replace(/\n/g, " ").slice(0, 80)}...`);
    }
    return;
  }

  // 실제 이동: .trash/ 로 rename (삭제 아님, 가역)
  mkdirSync(trash, { recursive: true });
  let moved = 0;
  for (const { fname, fpath } of targets) {
    const dest = join(trash, fname);
    try {
      renameSync(fpath, dest);
      console.log(`trash: ${fname}`);
      moved++;
    } catch (e) {
      console.error(`이동 실패: ${fname} → ${e.message}`);
    }
  }
  console.log(`완료: ${moved}건 .trash/ 로 이동.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
