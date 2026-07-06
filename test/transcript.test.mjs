import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastUserTurn, sessionDigest, lastTurnPair } from "../lib/transcript.mjs";

test("마지막 user 턴", () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  const p = join(d, "t.jsonl");
  writeFileSync(p, [
    JSON.stringify({ type: "user", message: { role: "user", content: "첫 발화 충분히 김" } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "x" }] } }),
    JSON.stringify({ type: "user", message: { role: "user", content: "마지막 결정 내용" } }),
  ].join("\n"));
  assert.equal(lastUserTurn(p), "마지막 결정 내용");
});

// ── A. 출처 필터: isMeta 메시지 제외 ─────────────────────────────

test("isMeta:true 메시지는 userTexts에서 제외된다", () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  const p = join(d, "t.jsonl");
  writeFileSync(p, [
    // isMeta:true — 스킬/시스템 주입, 제외되어야 함
    JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "스킬 주입 본문 내용입니다" } }),
    // 정상 발화 — 포함되어야 함
    JSON.stringify({ type: "user", message: { role: "user", content: "실제 사용자 발화" } }),
  ].join("\n"));
  const result = lastUserTurn(p);
  assert.equal(result, "실제 사용자 발화", "isMeta 메시지가 필터됐어야 함");
});

test("isMeta:true만 있으면 userTexts가 빈 배열", () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  const p = join(d, "t.jsonl");
  writeFileSync(p, [
    JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "스킬 주입" } }),
    JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "또 다른 주입" } }),
  ].join("\n"));
  const result = lastUserTurn(p);
  assert.equal(result, "", "isMeta만 있으면 빈 문자열 반환");
});

test("스킬 prefix(Base directory for this skill:)로 시작하는 텍스트 제외", () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  const p = join(d, "t.jsonl");
  writeFileSync(p, [
    // 스킬 주입 봉투 — 제외
    JSON.stringify({ type: "user", message: { role: "user", content: "Base directory for this skill: /path/to/skill\n스킬 설명 본문" } }),
    // 정상 발화
    JSON.stringify({ type: "user", message: { role: "user", content: "실제 결정 발화" } }),
  ].join("\n"));
  const result = lastUserTurn(p);
  assert.equal(result, "실제 결정 발화", "스킬 prefix 텍스트가 필터됐어야 함");
});

// ── A. lastTurnPair에서도 isMeta + skill prefix 제외 ─────────────

test("lastTurnPair: isMeta 메시지 제외", () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  const p = join(d, "t.jsonl");
  writeFileSync(p, [
    JSON.stringify({ type: "user", message: { role: "assistant", content: "이전 assistant 발화" } }),
    // isMeta — 제외되어야 함
    JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "스킬 시스템 주입" } }),
    // 정상 사용자 발화
    JSON.stringify({ type: "user", message: { role: "user", content: "실제 user 발화" } }),
  ].join("\n"));
  const { user } = lastTurnPair(p);
  assert.equal(user, "실제 user 발화", "isMeta 건너뛰고 실제 user 발화를 마지막으로");
});

test("lastTurnPair: 스킬 prefix 메시지 제외", () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  const p = join(d, "t.jsonl");
  writeFileSync(p, [
    JSON.stringify({ type: "user", message: { role: "user", content: "이전 실제 발화" } }),
    // 스킬 prefix — 제외
    JSON.stringify({ type: "user", message: { role: "user", content: "Base directory for this skill: /foo\n내용" } }),
  ].join("\n"));
  const { user } = lastTurnPair(p);
  assert.equal(user, "이전 실제 발화", "스킬 prefix 건너뛰고 실제 발화가 마지막");
});

// ── lastTurnPair 기본 동작 (origin.test.mjs에서 이전) ─────────────

test("lastTurnPair — user+assistant 교대", () => {
  const d = mkdtempSync(join(tmpdir(), "vd-tp-"));
  const p = join(d, "t.jsonl");
  writeFileSync(p, [
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: "첫 assistant 발화" } }),
    JSON.stringify({ type: "user", message: { role: "user", content: "두번째 user 발화" } }),
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: "두번째 assistant 발화" } }),
    JSON.stringify({ type: "user", message: { role: "user", content: "세번째 user 발화" } }),
  ].join("\n"));
  const pair = lastTurnPair(p);
  assert.equal(pair.user, "세번째 user 발화");
  assert.equal(pair.prevAssistant, "두번째 assistant 발화");
});

test("lastTurnPair — assistant 없음", () => {
  const d = mkdtempSync(join(tmpdir(), "vd-tp2-"));
  const p = join(d, "t.jsonl");
  writeFileSync(p, JSON.stringify({ type: "user", message: { role: "user", content: "첫 발화" } }));
  const pair = lastTurnPair(p);
  assert.equal(pair.user, "첫 발화");
  assert.equal(pair.prevAssistant, "");
});
