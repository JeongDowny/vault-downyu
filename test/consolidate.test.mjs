import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ── loadDedupState + state 파라미터 테스트 헬퍼 ───────────────────
async function freshFull() {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  process.env.VAULT_DOWNY_VAULT = d;
  mkdirSync(join(d, "notes"), { recursive: true });
  const rnd = Math.random();
  return {
    d,
    c: await import("../lib/consolidate.mjs?" + rnd),
    idx: await import("../lib/index.mjs?" + rnd),
  };
}

async function fresh() {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  process.env.VAULT_DOWNY_VAULT = d;
  mkdirSync(join(d, "notes"), { recursive: true });
  return { d, c: await import("../lib/consolidate.mjs?" + Math.random()),
           cand: await import("../lib/candidates.mjs?" + Math.random()) };
}

test("후보→노트 작성 + removeFirst", async () => {
  const { d, c, cand } = await fresh();
  cand.append({ text: "헥토로 가자", session: "s1", cwd: "/x/danbiPay" });
  const n = await c.run({
    extractFn: async () => [{ gist: "결제 헥토 결정", verbatim: "헥토로", type: "decision", tags: ["pg"] }],
    embedFn: async (t) => [t.length, 1],
  });
  assert.equal(n, 1);
  assert.equal(readdirSync(join(d, "notes")).length, 1);
  assert.equal(cand.loadAll().length, 0);
});

test("코사인>0.9 의미중복 스킵", async () => {
  const { d, c, idx } = await freshFull();
  const cand = await import("../lib/candidates.mjs?" + Math.random());
  // 기존 노트를 인덱스에 등록(실사용: consolidate가 매번 rebuild해 노트=인덱스 동기).
  // loadDedupState가 인덱스에서 기존 벡터를 읽으므로 인덱스에 있어야 dedup 됨.
  writeFileSync(join(d, "notes", "old.md"),
    "---\nid: old\norigin: user-originated\ntags: []\n---\n\n## gist\n결제는 헥토\n", "utf8");
  await idx.rebuild([{ id: "old", gist: "결제는 헥토", verbatim: "", tags: [] }], async () => [1, 0]);
  cand.append({ text: "x", session: "s", cwd: "/x" });
  // 모든 임베딩 동일 벡터 → 기존과 코사인 1.0 → 스킵
  const n = await c.run({
    extractFn: async () => [{ gist: "헥토로 결제한다(표현다름)", verbatim: "v", type: "decision", tags: [] }],
    embedFn: async () => [1, 0],
  });
  assert.equal(n, 0);
});

test("처리 중 append 된 후보 보존", async () => {
  const { c, cand } = await fresh();
  cand.append({ text: "first", session: "s", cwd: "/x" });
  const n = await c.run({
    extractFn: async () => { cand.append({ text: "during", session: "s", cwd: "/x" }); return []; },
    embedFn: async () => [1, 0],
  });
  // 추출 0개라도 removeFirst(1) → during 1개 남아야
  const left = cand.loadAll();
  assert.equal(left.length, 1);
  assert.equal(left[0].text, "during");
});

// ── Phase 1 리팩터 검증 ────────────────────────────────────────────

test("consolidateCandidates: dateOverride로 note id 날짜 지정", async () => {
  const { c } = await fresh();
  const { written } = await c.consolidateCandidates({
    candTexts: ["헥토로 가자"],
    cwd: "/x/danbiPay",
    session: "s1",
    dateOverride: "2024-01-15T10:00:00.000Z",
    extractFn: async () => [{ gist: "결제 헥토 선택", verbatim: "헥토로 가자", type: "fact", tags: [] }],
    embedFn: async (t) => [t.length, 1],
  });
  assert.equal(written.length, 1);
  assert.ok(written[0].startsWith("20240115-"), `id가 20240115-로 시작해야 함: ${written[0]}`);
});

test("consolidateCandidates: extractFn 실패 시 throw (후보 보존 위임)", async () => {
  const { c } = await fresh();
  await assert.rejects(
    () => c.consolidateCandidates({
      candTexts: ["test"],
      extractFn: async () => { throw new Error("ollama down"); },
      embedFn: async () => [1, 0],
    }),
    /ollama down/
  );
});

test("run: extractFn 실패 시 후보 보존(removeFirst 안 함)", async () => {
  const { c, cand } = await fresh();
  cand.append({ text: "보존되어야 함", session: "s", cwd: "/x" });
  const n = await c.run({
    extractFn: async () => { throw new Error("fail"); },
    embedFn: async () => [1, 0],
  });
  assert.equal(n, 0);
  const left = cand.loadAll();
  assert.equal(left.length, 1);
  assert.equal(left[0].text, "보존되어야 함");
});

// ── dedup state (O(n²)→O(n)) 테스트 ──────────────────────────────

test("loadDedupState: 빈 인덱스 → 빈 state 반환", async () => {
  const { c } = await freshFull();
  const state = await c.loadDedupState(async () => []);
  assert.ok(state.seenNorm instanceof Set, "seenNorm은 Set이어야 함");
  assert.equal(state.seenNorm.size, 0, "빈 seenNorm");
  assert.deepEqual(state.seenVecs, [], "빈 seenVecs");
  assert.deepEqual(state.gists, [], "빈 gists");
});

test("loadDedupState: 인덱스에서 state 구성 — 재임베딩 없음", async () => {
  const { c, idx } = await freshFull();
  const notes = [
    { id: "a", path: "/a", created: "c", origin: "user-originated", modality: "committed", scope: {}, tags: [], gist: "헥토 결제", verbatim: "" },
    { id: "b", path: "/b", created: "c", origin: "user-originated", modality: "committed", scope: {}, tags: [], gist: "비용 절감", verbatim: "" },
  ];
  let rebuildEmbedCalls = 0;
  await idx.rebuild(notes, async () => { rebuildEmbedCalls++; return [1, 0]; });

  // loadDedupState 호출 시 embedFn은 절대 호출되지 않아야 함
  let loadStateEmbedCalls = 0;
  const state = await c.loadDedupState(async () => { loadStateEmbedCalls++; return [1, 0]; });

  assert.equal(loadStateEmbedCalls, 0, "loadDedupState는 임베딩 호출 없음");
  assert.equal(state.gists.length, 2, "gists 2개");
  assert.ok(state.gists.includes("헥토 결제"), "gist 1 포함");
  assert.ok(state.gists.includes("비용 절감"), "gist 2 포함");
  assert.equal(state.seenVecs.length, 2, "seenVecs 2개");
  assert.equal(state.seenNorm.size, 2, "seenNorm 2개");
});

test("consolidateCandidates: state 있으면 기존 노트 재임베딩 없음", async () => {
  const { c } = await freshFull();
  const embedCalls = [];
  const mockEmbed = async (t) => { embedCalls.push(t); return [t.length, 1]; };

  // state에 기존 노트 정보 직접 구성 (인덱스에서 온 것처럼)
  const state = {
    seenNorm: new Set(["헥토결제"]),   // norm("헥토 결제")
    seenVecs: [[0.5, 0.5]],
    gists: ["헥토 결제"],
  };

  await c.consolidateCandidates({
    candTexts: ["새로운 내용"],
    session: "s1",
    dateOverride: "2024-01-15T10:00:00.000Z",
    extractFn: async () => [
      { gist: "새로운 결정사항", verbatim: "새로운 내용", type: "fact", tags: [] },
    ],
    embedFn: mockEmbed,
    state,
  });

  // embedFn이 기존 gist("헥토 결제")에 대해서는 절대 호출 안 됨
  assert.ok(!embedCalls.includes("헥토 결제"), "기존 state 노트는 재임베딩 안 함");
  // 새 후보는 임베딩 됨
  assert.ok(embedCalls.includes("새로운 결정사항"), "새 노트는 임베딩 함");
});

test("consolidateCandidates: state mutate — 첫 호출 결과가 둘째 호출 dedup에 반영", async () => {
  const { c } = await freshFull();
  const mockEmbed = async (t) => [t.length, 1];
  const state = { seenNorm: new Set(), seenVecs: [], gists: [] };

  // 1차 호출: "새로운 결정" 노트 쓰기
  const r1 = await c.consolidateCandidates({
    candTexts: ["헥토로 결제"],
    session: "s1",
    dateOverride: "2024-01-15T10:00:00.000Z",
    extractFn: async () => [{ gist: "새로운 결정", verbatim: "헥토로", type: "decision", tags: [] }],
    embedFn: mockEmbed,
    state,
  });
  assert.equal(r1.written.length, 1, "1차 호출에서 노트 1개 생성");
  assert.ok(state.gists.includes("새로운 결정"), "state.gists에 새 gist 추가됨(mutate)");
  assert.ok(state.seenNorm.has("새로운결정"), "state.seenNorm에 norm 추가됨(mutate)");

  // 2차 호출: 같은 gist → state 기반 norm 스킵
  const r2 = await c.consolidateCandidates({
    candTexts: ["또 헥토"],
    session: "s2",
    dateOverride: "2024-01-16T10:00:00.000Z",
    extractFn: async () => [{ gist: "새로운 결정", verbatim: "또 헥토", type: "decision", tags: [] }],
    embedFn: mockEmbed,
    state,
  });
  assert.equal(r2.written.length, 0, "2차 호출에서 state 기반 중복 스킵");
});
