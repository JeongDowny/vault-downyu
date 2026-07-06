import { test } from "node:test";
import assert from "node:assert";
import { scan, redact, redactForExternal } from "../lib/secrets.mjs";

test("scan/redact — 기존 패턴 회귀 없음(OpenAI 키)", () => {
  const text = "key: sk-abcdefghijklmnopqrstuvwx";
  assert.deepEqual(scan(text), ["openai"]);
  assert.equal(redact(text), "key: [REDACTED:openai]");
});

test("이메일 redact 라운드트립 — [EMAIL]로 치환", () => {
  const text = "연락처: daun5535@enternext.co.kr 입니다";
  assert.ok(scan(text).includes("email"));
  assert.equal(redact(text), "연락처: [EMAIL] 입니다");
});

test("한국 휴대폰 redact 라운드트립 — [PHONE]으로 치환(하이픈 유무 모두)", () => {
  const withDash = "전화번호는 010-1234-5678 입니다";
  const noDash = "전화번호는 01012345678 입니다";
  assert.ok(scan(withDash).includes("phone"));
  assert.equal(redact(withDash), "전화번호는 [PHONE] 입니다");
  assert.ok(scan(noDash).includes("phone"));
  assert.equal(redact(noDash), "전화번호는 [PHONE] 입니다");
});

test("redactForExternal — 계좌형 숫자를 [ACCOUNT]로 가림", () => {
  const text = "입금 계좌: 123-456789-01";
  assert.equal(redactForExternal(text), "입금 계좌: [ACCOUNT]");
});

test("기본 redact는 계좌형 숫자를 가리지 않음(오탐 방지, 저장 경로 전용)", () => {
  const text = "입금 계좌: 123-456789-01";
  assert.equal(redact(text), text);
});

test("redactForExternal — 휴대폰 번호는 [PHONE]으로만 남고 [ACCOUNT] 중복 치환 안 됨", () => {
  const text = "연락처 010-1234-5678";
  assert.equal(redactForExternal(text), "연락처 [PHONE]");
});
