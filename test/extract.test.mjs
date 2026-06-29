import { test } from "node:test";
import assert from "node:assert";
import { extractNotes, ExtractError, isGrounded } from "../lib/extract.mjs";

const mock = (content) => async () => ({ ok: true, json: async () => ({ message: { content } }) });

// ── isGrounded 테스트 ──────────────────────────────────────────

test("isGrounded: 발명 gist → false", () => {
  // gist에 "비용대비효과 낮음"이라는 표현이 verbatim에 없음 → F2 발명
  const gist = "프록시는 비용대비효과 낮음";
  const verbatim = "프록시 대신 저속+쿨다운 해도 되나?";
  assert.equal(isGrounded(gist, verbatim), false);
});

test("isGrounded: verbatim 발췌 gist → true", () => {
  // gist가 verbatim 토큰을 그대로 사용
  const gist = "헥토로 가자";
  const verbatim = "헥토로 가자 결제는 헥토로 결정";
  assert.equal(isGrounded(gist, verbatim), true);
});

test("isGrounded: 빈 gist → false", () => {
  assert.equal(isGrounded("", "어떤 verbatim"), false);
});

test("isGrounded: 단정화된 gist → false (질문을 사실로 재작성)", () => {
  // "써야 됨?" → "반드시 써야 한다" 로 재작성된 경우
  const gist = "드리즐 반드시 사용해야 한다";
  const verbatim = "굳이 드리즐 써야 됨?";
  assert.equal(isGrounded(gist, verbatim), false);
});

// ── 회귀: 교착어(조사·어미 변형) substring 매칭 ──
test("isGrounded: 조사 제거 발췌 → true (프록시 ⊂ 프록시는)", () => {
  assert.equal(isGrounded("프록시 좋다", "프록시는 좋다"), true);
});

test("isGrounded: 어미 변형 발췌 → true (이전 ⊂ 이전한다)", () => {
  assert.equal(isGrounded("헥토 이전", "헥토로 이전한다"), true);
});

// ── extractNotes modality 반환 ─────────────────────────────────

test("노트 파싱", async () => {
  // gist 토큰("헥토", "결정")이 verbatim 토큰에 포함 → grounding 통과 → gist 그대로 반환
  global.fetch = mock(JSON.stringify({ notes: [{ gist: "헥토 결정", verbatim: "헥토 결정 완료", type: "decision", tags: ["pg"] }] }));
  const n = await extractNotes(["헥토 결정 완료"], []);
  assert.equal(n[0].gist, "헥토 결정");
});

test("정상 빈배열", async () => {
  global.fetch = mock(JSON.stringify({ notes: [] }));
  assert.deepEqual(await extractNotes(["x"], []), []);
});

test("깨진 JSON → ExtractError", async () => {
  global.fetch = mock("이건 JSON 아님 {");
  await assert.rejects(() => extractNotes(["x"], []), ExtractError);
});

test("호출 실패 → ExtractError", async () => {
  global.fetch = async () => { throw new Error("down"); };
  await assert.rejects(() => extractNotes(["x"], []), ExtractError);
});

test("extractNotes: modality 포함 반환 (LLM이 제공 시)", async () => {
  global.fetch = mock(JSON.stringify({ notes: [{ gist: "헥토로", verbatim: "헥토로 가자", modality: "committed", tags: [] }] }));
  const n = await extractNotes(["헥토로 가자"], []);
  assert.equal(n[0].modality, "committed");
});

test("extractNotes: modality 누락 시 기본값 committed", async () => {
  global.fetch = mock(JSON.stringify({ notes: [{ gist: "헥토로", verbatim: "헥토로 가자", tags: [] }] }));
  const n = await extractNotes(["헥토로 가자"], []);
  assert.equal(n[0].modality, "committed");
});

test("extractNotes: isGrounded 위반 시 gist → verbatim 첫 문장 폴백(drop 아님)", async () => {
  // gist에 verbatim에 없는 발명 토큰 포함 → 폴백
  global.fetch = mock(JSON.stringify({
    notes: [{ gist: "프록시는 성능저하 유발", verbatim: "프록시 대신 저속+쿨다운 해도 되나?", modality: "exploring", tags: [] }]
  }));
  const n = await extractNotes(["프록시 대신 저속+쿨다운 해도 되나?"], []);
  // 폴백 → gist가 verbatim에서 추출됨 (drop되지 않음)
  assert.equal(n.length, 1, "drop 아닌 폴백");
  // 폴백 gist는 verbatim 기반이어야 함
  assert.ok(isGrounded(n[0].gist, n[0].verbatim), "폴백 후 grounded 통과");
});
