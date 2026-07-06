import { test } from "node:test";
import assert from "node:assert";
import { buildQuery, rank, formatInjection, shouldSkipRetrieval } from "../lib/retrieve.mjs";
import { buildAliasIndex } from "../lib/projects.mjs";

test("buildQuery 직전턴 포함", () => {
  assert.ok(buildQuery("왜안돼?", ["앞맥락"]).includes("앞맥락"));
});

test("formatInjection 빈/계약", () => {
  assert.equal(formatInjection([]), "");
  const t = formatInjection([{ id: "a", gist: "삼성 SHORT", created: "2026-06-08", score: 0.9 }]);
  assert.ok(t.includes("과거") && t.includes("무시해도") && t.includes("삼성 SHORT") && t.includes("2026-06-08"));
});

test("formatInjection — verbatim 발췌 포함", () => {
  const results = [{ id: "a", gist: "헥토 결정", created: "2026-06-08", score: 0.9, verbatim: "헥토로 결제 진행하기로 했음" }];
  const t = formatInjection(results);
  assert.ok(t.includes("↳"), "verbatim 발췌 포함");
  assert.ok(t.includes("헥토로 결제"), "verbatim 내용 포함");
});

test("formatInjection — verbatim 없으면 ↳ 없음", () => {
  const results = [{ id: "b", gist: "결정사항", created: "2026-06-08", score: 0.8, verbatim: "" }];
  const t = formatInjection(results);
  assert.ok(!t.includes("↳"), "verbatim 없으면 ↳ 미포함");
});

test("superseded_by 있는 노트 제외", () => {
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "old", scope: {}, created: "2026-01-01", gist: "old", tags: [], superseded_by: "new" },
      { id: "new", scope: {}, created: "2026-06-01", gist: "new", tags: [], superseded_by: null },
    ]
  };
  const { results } = rank([1, 0], idx, null, 5);
  assert.ok(results.every((m) => m.id !== "old"), "superseded 노트는 제외");
  assert.ok(results.some((m) => m.id === "new"));
});

test("created 최신이 동점에서 우선", () => {
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "older", scope: {}, created: "2026-01-01", gist: "g", tags: [] },
      { id: "newer", scope: {}, created: "2026-06-01", gist: "g", tags: [] },
    ]
  };
  const { results } = rank([1, 0], idx, null, 2);
  assert.equal(results[0].id, "newer", "최신이 앞에 와야 함");
});

// ── T10 적응 게이트 ─────────────────────────────────────────────

test("rank: 존재 게이트 — top1 raw가 0 이하면 빈 배열(직교 벡터)", () => {
  // 쿼리 벡터 [1,0]과 직교 벡터 [0,1]의 코사인은 0 → 존재 게이트에서 즉시 컷
  const idx = {
    dim: 2, rows: new Float32Array([0, 1, 0, 1]),
    meta: [
      { id: "a", scope: {}, created: "2026-01-01", modality: "committed", gist: "g", tags: [] },
      { id: "b", scope: {}, created: "2026-01-01", modality: "exploring", gist: "g2", tags: [] },
    ]
  };
  const { results, empty } = rank([1, 0], idx, null, 5);
  assert.deepEqual(results, [], "무매치는 빈 배열");
  assert.equal(empty, true);
});

test("rank: 통계 컷 — 노이즈 다수(GATE_MIN_SAMPLE 이상) 중 튀는 강한 매치만 통과", () => {
  // 강한 매치 2개(raw 0.70/0.65) + 노이즈 8개(raw 0.05~0.18) — 표본이 충분해 mean+kσ 컷 발동.
  const rowsArr = [
    [0.70, 0.71414], [0.65, 0.75993],
    [0.05, 0.99875], [0.08, 0.99679], [0.10, 0.99499], [0.12, 0.99277],
    [0.15, 0.98869], [0.18, 0.98366], [0.09, 0.99594], [0.11, 0.99392],
  ];
  const ids = ["s1", "s2", "z1", "z2", "z3", "z4", "z5", "z6", "z7", "z8"];
  const rows = new Float32Array(rowsArr.flat());
  const meta = ids.map((id, i) => ({
    id, scope: {}, created: `2026-01-${String(i + 1).padStart(2, "0")}`, modality: "committed", gist: id, tags: [],
  }));
  const idx = { dim: 2, rows, meta };
  const { results } = rank([1, 0], idx, null, 10);
  assert.deepEqual(results.map((m) => m.id).sort(), ["s1", "s2"], "노이즈는 통계 컷에서 제외, 강한 매치만 통과");
});

test("rank: 후보가 GATE_MIN_SAMPLE 미만이면 통계 컷 skip(작은 풀은 그대로 통과)", () => {
  // 표본 2개뿐 — 통계 컷을 적용하면 평균 이하인 쪽이 왜곡되어 잘릴 수 있어 skip돼야 한다.
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "hi", scope: {}, created: "2026-01-01", modality: "committed", gist: "g", tags: [] },
      { id: "lo", scope: {}, created: "2026-01-01", modality: "committed", gist: "g2", tags: [] },
    ],
  };
  const { results } = rank([1, 0], idx, null, 2);
  assert.equal(results.length, 2, "표본 부족 시 둘 다 통과");
});

test("shouldSkipRetrieval: 순수 명령어/초단문은 스킵", () => {
  assert.equal(shouldSkipRetrieval("커밋해줘"), true);
  assert.equal(shouldSkipRetrieval("가자"), true);
  assert.equal(shouldSkipRetrieval("ㄱㄱ"), true);
  assert.equal(shouldSkipRetrieval(""), true);
  assert.equal(shouldSkipRetrieval("   "), true);
});

test("shouldSkipRetrieval: 참조성 짧은 질문/일반 프롬프트는 스킵 안 함", () => {
  assert.equal(shouldSkipRetrieval("이거 왜 안돼?"), false);
  assert.equal(shouldSkipRetrieval("헥토 결제 이슈 어떻게 됐었지"), false);
});

// ── T4/기존 modality 가중 (origin 제거 후) ─────────────────────

test("rank: modality 가중 — committed가 exploring보다 동일 raw에서 상위", () => {
  // 두 벡터 모두 동일([1,0]) → raw cosine 동일. modality 가중으로 순서 결정
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "exp", scope: {}, created: "2026-01-01", modality: "exploring", gist: "고민", tags: [] },
      { id: "com", scope: {}, created: "2026-01-01", modality: "committed", gist: "결정", tags: [] },
    ]
  };
  const { results } = rank([1, 0], idx, null, 2);
  assert.equal(results[0].id, "com", "committed가 exploring보다 상위");
  assert.ok(results[0].score > results[1].score, "committed score > exploring score");
});

test("rank: rawScore 필드가 weighted score와 별도로 존재", () => {
  const idx = {
    dim: 2, rows: new Float32Array([1, 0]),
    meta: [{ id: "x", scope: {}, created: "2026-01-01", modality: "exploring", gist: "g", tags: [] }]
  };
  const { results } = rank([1, 0], idx, null, 1);
  assert.ok(results.length === 1);
  assert.ok(typeof results[0].rawScore === "number", "rawScore 필드 존재");
  // exploring 가중(0.4)이 적용된 score는 rawScore보다 낮아야 함
  assert.ok(results[0].score < results[0].rawScore, "weighted score < rawScore (exploring demote)");
});

// ── T12 표준 MMR ───────────────────────────────────────────────

test("rank: T12 표준 MMR — 근접중복 노트는 k 미만이면 완전히 배제됨", () => {
  // dup1/dup2는 거의 동일(raw 0.9, 서로 코사인 1) — k(2)를 dup1+diff가 채우면 dup2는 탈락해야 함.
  // diff는 raw는 dup보다 낮지만(0.75) dup1과의 유사도가 낮아(~0.39) 다양성 항에서 유리하다.
  const rowsArr = [
    [0.9, 0.43589],       // dup1
    [0.9, 0.43589],       // dup2 (dup1과 동일 벡터)
    [0.75, -0.66144],     // diff
  ];
  const idx = {
    dim: 2, rows: new Float32Array(rowsArr.flat()),
    meta: [
      { id: "dup1", scope: {}, created: "2026-01-01", modality: "committed", gist: "운영 브랜치 DB", tags: [] },
      { id: "dup2", scope: {}, created: "2026-01-02", modality: "committed", gist: "운영 브랜치 DB 재진술", tags: [] },
      { id: "diff", scope: {}, created: "2026-01-03", modality: "committed", gist: "다른 주제", tags: [] },
    ]
  };
  const { results } = rank([1, 0], idx, null, 2);
  const ids = results.map((m) => m.id);
  assert.ok(!(ids.includes("dup1") && ids.includes("dup2")), "근접중복은 1개만 선택됨");
  assert.ok(ids.includes("diff"), "다양성 확보 위해 diff는 선택됨");
});

// ── T7 프로젝트 하드필터 ─────────────────────────────────────────

test("rank: T7 하드필터 — 동일 project 풀이 k 이상이면 타 project는 완전 배제", () => {
  const registry = { projects: { quant: { aliases: [], paths: [], subscopes: [] }, fin: { aliases: [], paths: [], subscopes: [] } } };
  const aliasIndex = buildAliasIndex(registry);
  const rowsArr = [
    [0.95, 0.312],  // o1(fin) — raw 최고점이지만 타 project
    [0.90, 0.4359], // m1(quant)
    [0.85, 0.527],  // m2(quant)
  ];
  const idx = {
    dim: 2, rows: new Float32Array(rowsArr.flat()),
    meta: [
      { id: "o1", scope: { project: "fin" }, created: "2026-01-01", modality: "committed", gist: "g", tags: [] },
      { id: "m1", scope: { project: "quant" }, created: "2026-01-02", modality: "committed", gist: "g", tags: [] },
      { id: "m2", scope: { project: "quant" }, created: "2026-01-03", modality: "committed", gist: "g", tags: [] },
    ]
  };
  const { results } = rank([1, 0], idx, "quant", 2, { registry, aliasIndex });
  assert.deepEqual(results.map((m) => m.id).sort(), ["m1", "m2"], "동일 project 풀이 충분하면 raw 최고점이라도 타 project 배제");
});

test("rank: T7 하드필터 — 동일 project 풀이 k 미만이면 전역 폴백", () => {
  const registry = { projects: { quant: { aliases: [], paths: [], subscopes: [] }, fin: { aliases: [], paths: [], subscopes: [] } } };
  const aliasIndex = buildAliasIndex(registry);
  const rowsArr = [
    [0.90, 0.4359], // m1(quant) — 유일한 동일 project 노트
    [0.85, 0.527],  // o1(fin)
    [0.80, 0.6],    // o2(fin)
  ];
  const idx = {
    dim: 2, rows: new Float32Array(rowsArr.flat()),
    meta: [
      { id: "m1", scope: { project: "quant" }, created: "2026-01-01", modality: "committed", gist: "g", tags: [] },
      { id: "o1", scope: { project: "fin" }, created: "2026-01-02", modality: "committed", gist: "g", tags: [] },
      { id: "o2", scope: { project: "fin" }, created: "2026-01-03", modality: "committed", gist: "g", tags: [] },
    ]
  };
  const { results } = rank([1, 0], idx, "quant", 2, { registry, aliasIndex });
  assert.equal(results.length, 2, "풀 부족 시 전역 폴백으로 k만큼 채움");
  assert.ok(results.some((m) => m.id === "m1"), "동일 project 노트는 폴백 풀에도 포함");
  assert.ok(results.some((m) => m.id === "o1" || m.id === "o2"), "부족분은 타 project로 채움");
});

test("rank: T7 project=null이면 하드필터 미적용(전역)", () => {
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6]),
    meta: [{ id: "f", scope: { project: "fin" }, created: "2026-01-01", modality: "committed", gist: "g", tags: [] }],
  };
  const { results } = rank([1, 0], idx, null, 1);
  assert.equal(results[0].id, "f", "project=null이면 scope 무관하게 전역 풀 사용");
});

// ── T9 로깅용 필드 ─────────────────────────────────────────────

test("rank: T9 로깅용 raw_top30/candidates/empty 필드 반환", () => {
  const idx = {
    dim: 2, rows: new Float32Array([0.8, 0.6, 0.8, -0.6]),
    meta: [
      { id: "a", scope: {}, created: "2026-01-01", modality: "committed", gist: "g", tags: [] },
      { id: "b", scope: {}, created: "2026-01-01", modality: "committed", gist: "g2", tags: [] },
    ]
  };
  const { raw_top30, candidates, results, empty } = rank([1, 0], idx, null, 2);
  assert.equal(raw_top30.length, 2);
  assert.ok(raw_top30.every((r) => typeof r.id === "string" && typeof r.raw === "number"));
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every((c) => typeof c.raw === "number" && typeof c.weighted === "number"));
  assert.equal(empty, results.length === 0);
});

test("formatInjection: exploring 노트 — '과거 고민/질문함' 라벨 포함", () => {
  const results = [{ id: "q", gist: "드리즐 써야되나", modality: "exploring", created: "2026-06-08", score: 0.6, rawScore: 0.6 }];
  const t = formatInjection(results);
  assert.ok(t.includes("과거 고민/질문함"), "exploring 라벨");
});

test("formatInjection: committed 노트 — '과거 결정' 라벨 포함", () => {
  const results = [{ id: "d", gist: "헥토로 결정", modality: "committed", created: "2026-06-08", score: 0.9, rawScore: 0.9 }];
  const t = formatInjection(results);
  assert.ok(t.includes("과거 결정"), "committed 라벨");
});

test("formatInjection: observed 노트 — '과거 관찰' 라벨 포함", () => {
  const results = [{ id: "o", gist: "워커 온디맨드", modality: "observed", created: "2026-06-08", score: 0.7, rawScore: 0.7 }];
  const t = formatInjection(results);
  assert.ok(t.includes("과거 관찰"), "observed 라벨");
});

test("formatInjection: 새 HEADER — 단정 금지 문구 포함", () => {
  const results = [{ id: "h", gist: "g", modality: "committed", created: "c", score: 0.9, rawScore: 0.9 }];
  const t = formatInjection(results);
  assert.ok(t.includes("단정적 사실로 취급하지 마라"), "새 HEADER 포함");
});

// ── CONFIRMED 결함 수정 (Opus 리뷰) ────────────────────────────
// 두 결함 모두 production이 항상 로드하는 mu(코퍼스 평균벡터)가 픽스처에 있어야
// 재현된다 — mu가 없으면(기존 테스트들처럼) 센터링이 스킵돼 버그가 감춰진다.

test("rank: 결함#1 MMR redundancy는 mu-centered 공간에서 계산돼야 함(anisotropy 오염 방지)", () => {
  // A/Ap는 진짜 근접중복(centered 공간에서도 sim~0.99). B는 A와 mu(배경) 방향 성분을
  // 공유해 raw 코사인은 높지만(anisotropy로 raw sim(A,B)=0.90) 실제 토픽(축2 vs 축3)은
  // 전혀 다른, centered 공간에서 확실히 구별되는(sim(A,B)=0.19) 노트.
  // redundancy를 raw로 계산하면(버그) A' 대신 Ap를 유지하고 B를 부당 배제한다.
  const dim = 4;
  const mu = new Float32Array([0.8, 0, 0, 0]);
  const A_raw = [0.950666, 0.310217, 0, 0];
  const Ap_raw = [0.965226, 0.261415, 0, 0]; // A와 거의 동일(진짜 근접중복)
  const B_raw = [0.950666, 0, 0.310217, 0]; // A와 raw는 유사해 보이나 실제 토픽은 다름
  const q_raw = [0.916099, 0.323329, 0.237108, 0];
  const rows = new Float32Array([...A_raw, ...Ap_raw, ...B_raw]);
  const idx = {
    dim, rows, mu,
    meta: [
      { id: "A", scope: {}, created: "2026-01-01", modality: "committed", gist: "A", tags: [] },
      { id: "Ap", scope: {}, created: "2026-01-02", modality: "committed", gist: "A의 재진술(근접중복)", tags: [] },
      { id: "B", scope: {}, created: "2026-01-03", modality: "committed", gist: "실제로 다른 주제(B)", tags: [] },
    ],
  };
  const { results } = rank(q_raw, idx, null, 2);
  const ids = results.map((m) => m.id);
  assert.ok(ids.includes("B"), "centered 공간에서 진짜 다른 주제인 B는 유지돼야 함");
  assert.ok(!ids.includes("Ap"), "centered 공간에서 진짜 근접중복인 Ap는 배제돼야 함");
});

test("rank: 결함#2 통계 게이트가 음수 아웃라이어 하나로 관련 top1까지 과필터하면 안 됨", () => {
  // top1(관련, raw 0.5) + 근접 후보 6개(raw 0.45, top1과 비슷한 수준으로 관련) +
  // 강한 음수 아웃라이어 1개(raw -0.9, mean-centering 후 코퍼스 평균과 반대 방향인 노트).
  // 전체(음수 포함) 8개로 mean/σ를 구하면 아웃라이어가 σ를 크게 부풀리고 mean을 낮춰
  // threshold(mean+1σ)가 top1(0.5)보다 커져 전부 컷된다 — 양수 후보만으로 통계를 내면
  // (여기선 양수 7개 < GATE_MIN_SAMPLE(8)이라 통계 컷 자체가 스킵돼) 정상 통과한다.
  const dim = 2;
  const mu = new Float32Array([0.5, 0]);
  const q_raw = [1, 0];
  const docRaw = (v) => [0.5 + v, Math.sqrt(Math.max(0, 1 - v * v))];
  const values = [0.5, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, -0.9];
  const ids = ["top1", "c1", "c2", "c3", "c4", "c5", "c6", "outlier"];
  const rows = new Float32Array(values.flatMap((v) => docRaw(v)));
  const meta = ids.map((id, i) => ({
    id, scope: {}, created: `2026-01-${String(i + 1).padStart(2, "0")}`, modality: "committed", gist: id, tags: [],
  }));
  const idx = { dim, rows, mu, meta };
  const { results, empty } = rank(q_raw, idx, null, 3);
  assert.equal(empty, false, "관련 top1이 있는데 빈 주입이면 안 됨");
  assert.ok(results.some((m) => m.id === "top1"), "관련 top1 노트는 주입돼야 함");
});
