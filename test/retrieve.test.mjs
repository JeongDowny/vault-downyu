import { test } from "node:test";
import assert from "node:assert";
import { buildQuery, rank, formatInjection } from "../lib/retrieve.mjs";

test("buildQuery 직전턴 포함", () => {
  assert.ok(buildQuery("왜안돼?", ["앞맥락"]).includes("앞맥락"));
});

test("rank scope 강등", () => {
  const idx = { dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [{ id: "m", scope: { project: "quant" }, created: "c", origin: "user-originated", gist: "g1", tags: [] },
           { id: "o", scope: { project: "fin" }, created: "c", origin: "user-originated", gist: "g2", tags: [] }] };
  const out = rank([1, 0], idx, "/x/quant", 2);
  assert.equal(out[0].id, "m");
  assert.ok(out[0].score > out[1].score);
});

test("formatInjection 빈/계약", () => {
  assert.equal(formatInjection([]), "");
  const t = formatInjection([{ id: "a", gist: "삼성 SHORT", origin: "user-originated", created: "2026-06-08", score: 0.9 }]);
  assert.ok(t.includes("과거") && t.includes("무시해도") && t.includes("삼성 SHORT") && t.includes("2026-06-08"));
});

test("origin 가중 — model-proposed-approved가 user-originated보다 낮은 score", () => {
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "u", scope: {}, created: "2026-01-01", origin: "user-originated", gist: "g1", tags: [] },
      { id: "m", scope: {}, created: "2026-01-01", origin: "model-proposed-approved", gist: "g2", tags: [] },
    ]
  };
  const out = rank([1, 0], idx, null, 2);
  assert.equal(out[0].id, "u");
  assert.ok(out[0].score > out[1].score);
});

test("formatInjection — verbatim 발췌 포함", () => {
  const results = [{ id: "a", gist: "헥토 결정", origin: "user-originated", created: "2026-06-08", score: 0.9, verbatim: "헥토로 결제 진행하기로 했음" }];
  const t = formatInjection(results);
  assert.ok(t.includes("↳"), "verbatim 발췌 포함");
  assert.ok(t.includes("헥토로 결제"), "verbatim 내용 포함");
});

test("formatInjection — verbatim 없으면 ↳ 없음", () => {
  const results = [{ id: "b", gist: "결정사항", origin: "user-originated", created: "2026-06-08", score: 0.8, verbatim: "" }];
  const t = formatInjection(results);
  assert.ok(!t.includes("↳"), "verbatim 없으면 ↳ 미포함");
});

test("superseded_by 있는 노트 제외", () => {
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "old", scope: {}, created: "2026-01-01", origin: "user-originated", gist: "old", tags: [], superseded_by: "new" },
      { id: "new", scope: {}, created: "2026-06-01", origin: "user-originated", gist: "new", tags: [], superseded_by: null },
    ]
  };
  const out = rank([1, 0], idx, null, 5);
  assert.ok(out.every((m) => m.id !== "old"), "superseded 노트는 제외");
  assert.ok(out.some((m) => m.id === "new"));
});

test("created 최신이 동점에서 우선", () => {
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "older", scope: {}, created: "2026-01-01", origin: "user-originated", gist: "g", tags: [] },
      { id: "newer", scope: {}, created: "2026-06-01", origin: "user-originated", gist: "g", tags: [] },
    ]
  };
  const out = rank([1, 0], idx, null, 2);
  assert.equal(out[0].id, "newer", "최신이 앞에 와야 함");
});

// ── P0 신규 테스트 ─────────────────────────────────────────────

test("rank: 전부 floor 미만이면 빈 배열", () => {
  // 쿼리 벡터 [1,0]과 직교 벡터 [0,1]의 코사인은 0 → SCORE_FLOOR(0.32) 미만
  const idx = {
    dim: 2, rows: new Float32Array([0, 1, 0, 1]),
    meta: [
      { id: "a", scope: {}, created: "2026-01-01", origin: "user-originated", modality: "committed", gist: "g", tags: [] },
      { id: "b", scope: {}, created: "2026-01-01", origin: "user-originated", modality: "exploring", gist: "g2", tags: [] },
    ]
  };
  const out = rank([1, 0], idx, null, 5);
  assert.deepEqual(out, [], "floor 미만은 모두 제외");
});

test("rank: modality 가중 — committed가 exploring보다 동일 raw에서 상위", () => {
  // 두 벡터 모두 동일([1,0]) → raw cosine 동일. modality 가중으로 순서 결정
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "exp", scope: {}, created: "2026-01-01", origin: "user-originated", modality: "exploring", gist: "고민", tags: [] },
      { id: "com", scope: {}, created: "2026-01-01", origin: "user-originated", modality: "committed", gist: "결정", tags: [] },
    ]
  };
  const out = rank([1, 0], idx, null, 2);
  assert.equal(out[0].id, "com", "committed가 exploring보다 상위");
  assert.ok(out[0].score > out[1].score, "committed score > exploring score");
});

test("rank: MMR — 근접중복 노트는 top-k에서 1개만", () => {
  // 두 노트 벡터가 거의 동일([1,0],[1,0]) → 둘 다 쿼리 매칭하나 MMR이 중복 1개 제거
  const idx = {
    dim: 2, rows: new Float32Array([1, 0, 1, 0, 0.8, 0.6]),
    meta: [
      { id: "dup1", scope: {}, created: "2026-01-01", origin: "user-originated", modality: "committed", gist: "운영 브랜치 DB", tags: [] },
      { id: "dup2", scope: {}, created: "2026-01-01", origin: "user-originated", modality: "committed", gist: "운영 브랜치 DB 재진술", tags: [] },
      { id: "diff", scope: {}, created: "2026-01-01", origin: "user-originated", modality: "committed", gist: "다른 주제", tags: [] },
    ]
  };
  const out = rank([1, 0], idx, null, 3);
  const ids = out.map((m) => m.id);
  // dup1/dup2 중 하나만, diff 포함
  assert.ok(!(ids.includes("dup1") && ids.includes("dup2")), "근접중복은 1개만");
  assert.ok(ids.includes("diff"), "구별되는 노트는 포함");
});

test("rank: rawScore 필드가 weighted score와 별도로 존재", () => {
  const idx = {
    dim: 2, rows: new Float32Array([1, 0]),
    meta: [{ id: "x", scope: {}, created: "2026-01-01", origin: "user-originated", modality: "exploring", gist: "g", tags: [] }]
  };
  const out = rank([1, 0], idx, null, 1);
  assert.ok(out.length === 1);
  assert.ok(typeof out[0].rawScore === "number", "rawScore 필드 존재");
  // exploring 가중(0.4)이 적용된 score는 rawScore보다 낮아야 함
  assert.ok(out[0].score < out[0].rawScore, "weighted score < rawScore (exploring demote)");
});

test("formatInjection: exploring 노트 — '과거 고민/질문함' 라벨 포함", () => {
  const results = [{ id: "q", gist: "드리즐 써야되나", origin: "user-originated", modality: "exploring", created: "2026-06-08", score: 0.6, rawScore: 0.6 }];
  const t = formatInjection(results);
  assert.ok(t.includes("과거 고민/질문함"), "exploring 라벨");
});

test("formatInjection: committed 노트 — '과거 결정' 라벨 포함", () => {
  const results = [{ id: "d", gist: "헥토로 결정", origin: "user-originated", modality: "committed", created: "2026-06-08", score: 0.9, rawScore: 0.9 }];
  const t = formatInjection(results);
  assert.ok(t.includes("과거 결정"), "committed 라벨");
});

test("formatInjection: observed 노트 — '과거 관찰' 라벨 포함", () => {
  const results = [{ id: "o", gist: "워커 온디맨드", origin: "user-originated", modality: "observed", created: "2026-06-08", score: 0.7, rawScore: 0.7 }];
  const t = formatInjection(results);
  assert.ok(t.includes("과거 관찰"), "observed 라벨");
});

test("formatInjection: 새 HEADER — 단정 금지 문구 포함", () => {
  const results = [{ id: "h", gist: "g", origin: "user-originated", modality: "committed", created: "c", score: 0.9, rawScore: 0.9 }];
  const t = formatInjection(results);
  assert.ok(t.includes("단정적 사실로 취급하지 마라"), "새 HEADER 포함");
});
