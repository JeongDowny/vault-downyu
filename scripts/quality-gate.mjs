#!/usr/bin/env node
/**
 * quality-gate.mjs — vault 노트 품질 측정.
 *
 * 사용:
 *   VAULT_DOWNY_VAULT=/tmp/vault-v2-staging node scripts/quality-gate.mjs
 *   node scripts/quality-gate.mjs  # 현재 VAULT_DOWNY_VAULT 또는 ~/vault-downy
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { notesDir } from "../lib/config.mjs";
import { parseNote } from "../lib/schema.mjs";
import { isGrounded } from "../lib/extract.mjs";
import { classifyModality } from "../lib/modality.mjs";

// ── 중국어/비한글 gist 감지 ────────────────────────────────────────
// CJK Unified Ideographs: 4E00-9FFF (중국어/일본어 한자 포함)
// 한글: AC00-D7AF, 자모: 1100-11FF
const CJK_NON_KOREAN = /[一-鿿㐀-䶿]/; // CJK (한자, 중국어 등)
const HAS_KOREAN = /[가-힯ᄀ-ᇿ]/;

function isChineseOrNonKorean(text) {
  return CJK_NON_KOREAN.test(text) && !HAS_KOREAN.test(text);
}

// ── committed 모순쌍 추정 ──────────────────────────────────────────
// 같은 tags + gist가 부정 형태인 쌍을 찾아 모순 후보로 표시.
// 정밀 코사인 분석 없이 규칙 기반으로 근사.
const NEG_PATTERN = /안|않|못|비|불|미|없|no |not |don't|doesn't/i;
function mightContradict(a, b) {
  // 동일 tags 집합이 겹치면 같은 주제
  const tagsA = new Set(a.tags);
  const tagsB = new Set(b.tags);
  const shared = [...tagsA].filter((t) => tagsB.has(t));
  if (shared.length === 0) return false;
  // 하나는 부정, 하나는 긍정이면 모순 후보
  const aNeg = NEG_PATTERN.test(a.gist);
  const bNeg = NEG_PATTERN.test(b.gist);
  return aNeg !== bNeg;
}

// ── 질문형 verbatim 감지 ──────────────────────────────────────────
const QUESTION_RE = /[?？]|는지|않나|됩니까|일까|할까|을까|ㄹ까|ㄴ가|되나/;

async function main() {
  const vault = process.env.VAULT_DOWNY_VAULT || (await import("../lib/config.mjs").then((m) => m.vaultDir()));
  process.stdout.write(`대상 vault: ${vault}\n\n`);

  let files = [];
  try { files = readdirSync(notesDir()).filter((f) => f.endsWith(".md")).sort(); } catch {
    process.stdout.write("노트 없음 (notes/ 디렉토리 미존재)\n");
    return;
  }

  const notes = [];
  for (const f of files) {
    try { notes.push(parseNote(readFileSync(join(notesDir(), f), "utf8"), join(notesDir(), f))); }
    catch (e) { process.stderr.write(`skip ${f}: ${e.message}\n`); }
  }

  if (!notes.length) {
    process.stdout.write("노트 없음\n");
    return;
  }

  // ── 측정 ────────────────────────────────────────────────────────

  // F1: 질문형 verbatim인데 modality≠exploring
  const f1Residual = notes.filter(
    (n) => QUESTION_RE.test(n.verbatim) && n.modality !== "exploring"
  );

  // F2: gist⊄verbatim (isGrounded false)
  const f2Residual = notes.filter((n) => n.gist && n.verbatim && !isGrounded(n.gist, n.verbatim));

  // 중국어/비한글 gist
  const chineseGists = notes.filter((n) => isChineseOrNonKorean(n.gist));

  // modality 분포
  const modalityDist = { committed: 0, exploring: 0, observed: 0 };
  for (const n of notes) {
    const m = n.modality || "committed";
    modalityDist[m] = (modalityDist[m] || 0) + 1;
  }

  // committed 모순쌍 추정 (tag 겹침 + 부정/긍정 반전)
  const committedNotes = notes.filter((n) => n.modality === "committed" || !n.modality);
  const contradictionPairs = [];
  for (let i = 0; i < committedNotes.length; i++) {
    for (let j = i + 1; j < committedNotes.length; j++) {
      if (mightContradict(committedNotes[i], committedNotes[j])) {
        contradictionPairs.push([committedNotes[i], committedNotes[j]]);
      }
    }
  }

  // ── 출력 ────────────────────────────────────────────────────────
  process.stdout.write(`총 노트: ${notes.length}개\n\n`);

  process.stdout.write(`[modality 분포]\n`);
  for (const [m, cnt] of Object.entries(modalityDist)) {
    const pct = ((cnt / notes.length) * 100).toFixed(1);
    process.stdout.write(`  ${m}: ${cnt} (${pct}%)\n`);
  }

  process.stdout.write(`\n[F1 잔존] 질문형 verbatim이지만 modality≠exploring: ${f1Residual.length}개\n`);
  if (f1Residual.length) {
    process.stdout.write(`  비율: ${((f1Residual.length / notes.length) * 100).toFixed(1)}%\n`);
    for (const n of f1Residual.slice(0, 5)) {
      process.stdout.write(`  - [${n.modality}] ${n.gist.slice(0, 60)}\n`);
    }
    if (f1Residual.length > 5) process.stdout.write(`  ... 외 ${f1Residual.length - 5}개\n`);
  }

  process.stdout.write(`\n[F2 잔존] gist⊄verbatim (isGrounded=false): ${f2Residual.length}개\n`);
  if (f2Residual.length) {
    process.stdout.write(`  비율: ${((f2Residual.length / notes.length) * 100).toFixed(1)}%\n`);
    for (const n of f2Residual.slice(0, 5)) {
      process.stdout.write(`  - gist: ${n.gist.slice(0, 50)}\n`);
      process.stdout.write(`    verbatim: ${n.verbatim.slice(0, 60)}\n`);
    }
    if (f2Residual.length > 5) process.stdout.write(`  ... 외 ${f2Residual.length - 5}개\n`);
  }

  process.stdout.write(`\n[중국어/비한글 gist]: ${chineseGists.length}개\n`);
  for (const n of chineseGists.slice(0, 5)) {
    process.stdout.write(`  - ${n.gist.slice(0, 60)}\n`);
  }

  process.stdout.write(`\n[committed 모순쌍 추정]: ${contradictionPairs.length}쌍\n`);
  for (const [a, b] of contradictionPairs.slice(0, 3)) {
    process.stdout.write(`  - "${a.gist.slice(0, 40)}" vs "${b.gist.slice(0, 40)}"\n`);
  }
  if (contradictionPairs.length > 3) process.stdout.write(`  ... 외 ${contradictionPairs.length - 3}쌍\n`);

  process.stdout.write("\n");
}

main().catch((e) => {
  process.stderr.write(`FATAL: ${e.stack || e}\n`);
  process.exit(1);
});
