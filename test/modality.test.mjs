import { test } from "node:test";
import assert from "node:assert";
import { classifyModality } from "../lib/modality.mjs";

test("classifyModality: 의문형 → exploring", () => {
  assert.equal(classifyModality("굳이 드리즐 써야됨?", undefined), "exploring");
});

test("classifyModality: 확정 키워드 → committed", () => {
  assert.equal(classifyModality("헥토로 가자", undefined), "committed");
});

test("classifyModality: 관찰 + LLM observed → observed", () => {
  assert.equal(classifyModality("워커는 온디맨드 구조", "observed"), "observed");
});

test("classifyModality: 한국어 의문 종결어미 ~까 → exploring", () => {
  assert.equal(classifyModality("이 방식이 괜찮을까", undefined), "exploring");
});

test("classifyModality: 한국어 ~는지 → exploring", () => {
  assert.equal(classifyModality("이게 맞는지 모르겠다", undefined), "exploring");
});

test("classifyModality: 확정 키워드가 있으면 ?여도 committed", () => {
  // "이걸로 하기로 했나?" 처럼 확정 키워드 포함
  assert.equal(classifyModality("이걸로 하기로 결정?", undefined), "committed");
});

test("classifyModality: LLM modality exploring 보조로 사용", () => {
  // verbatim이 평서문이지만 LLM이 exploring 판정 → exploring
  assert.equal(classifyModality("아마 리액트가 나을 것 같다", "exploring"), "exploring");
});

test("classifyModality: 기본값 committed (아무 단서 없음)", () => {
  assert.equal(classifyModality("Redis 캐시 레이어 추가함", undefined), "committed");
});

test("classifyModality: 확정 키워드 하자 → committed (의문 아님)", () => {
  assert.equal(classifyModality("배포 하자", undefined), "committed");
});

// ── 회귀: Opus 검증이 잡은 엣지케이스 ──
test("classifyModality: '이걸로 갈까?' → exploring (지시어 오분류 방지)", () => {
  assert.equal(classifyModality("이걸로 갈까?", undefined), "exploring");
  assert.equal(classifyModality("이걸로 괜찮나?", undefined), "exploring");
});

test("classifyModality: '미확정' 부정형 → committed 오인 안 함", () => {
  assert.equal(classifyModality("아직 미확정이야?", undefined), "exploring");
});

test("classifyModality: 결정론 질문이 LLM observed보다 우선", () => {
  assert.equal(classifyModality("메모리 누수 있나?", "observed"), "exploring");
});
