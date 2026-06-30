import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cheapScore } from "../lib/gate.mjs";
import { scan, redact } from "../lib/secrets.mjs";

test("gate: KW 없는 40자+ 발화 통과 (recall 우선)", () => {
  // 40자 이상이면 KW 없어도 score>=2 → 통과
  const longNoKw = "이 문장은 특별한 키워드 없이 그냥 길게 작성한 발화인데 분명 40자 이상임";
  assert.ok(cheapScore(longNoKw) >= 2, "40자+ KW없는 발화는 admit 됨");
});

test("gate: 짧은 잡담 탈락 (40자 미만 + KW없음 + FP없음)", () => {
  assert.ok(cheapScore("이거 고쳐") < 2, "짧은 잡담은 탈락");
});

test("gate: 40자+ + KW 발화 통과", () => {
  const longWithKw = "앞으로 결제는 헥토로 가기로 결정했으며 다른 PG사는 검토하지 않기로 함";
  assert.ok(cheapScore(longWithKw) >= 2, "40자+ KW포함 발화 통과");
});

test("gate: 짧은 발화 + KW + FP → 통과", () => {
  // 짧은 발화라도 KW+FP 모두 있으면 score=2 → 통과
  const short = "나는 앞으로 헥토로 결정";
  assert.ok(cheapScore(short) >= 2, "짧은 발화 KW+FP 조합 통과");
});

test("gate: KW 없는 짧은 선호도 통과 (recall 우선, FN 방지)", () => {
  // KW 없는 한국어 짧은 선호 — 15자 이상이면 통과(가치판단은 claude+durability 위임)
  assert.ok(cheapScore("디자인 최대한 직관적이고 미니멀하게") >= 2, "KW 없는 선호 통과");
  assert.ok(cheapScore("앞으로 결제는 헥토로 가기로 결정") >= 2, "지속 결정 통과");
});

test("gate: 매우 짧은 ack만 탈락 (스킬 본문 FP는 transcript isMeta에서 차단)", () => {
  // gate는 비-content ack만 거름. 긴 스킬 본문(>=15)은 length로 통과하나
  // 출처 필터(transcript isMeta/skill prefix)가 상류에서 막음 — gate 책임 아님.
  assert.ok(cheapScore("ㅇㅇ") < 2 && cheapScore("다시") < 2, "짧은 ack 탈락");
});

test("secrets", () => {
  assert.ok(scan("sk-abcdefghijklmnopqrstuvwx").length);
  assert.ok(scan("901231-1234567").length);
  assert.deepEqual(scan("평범한 결정 문장"), []);
  assert.ok(redact("키 sk-abcdefghijklmnopqrstuvwx").includes("[REDACTED"));
});

test("candidates append/load/removeFirst", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const c = await import("../lib/candidates.mjs?" + Math.random());
  c.append({ text: "a" }); c.append({ text: "b" }); c.append({ text: "c" });
  assert.equal(c.loadAll().length, 3);
  assert.equal(statSync(join(d, ".derived", "candidates.jsonl")).mode.toString(8).slice(-3), "600");
  c.removeFirst(2);
  const left = c.loadAll();
  assert.equal(left.length, 1);
  assert.equal(left[0].text, "c");
});
