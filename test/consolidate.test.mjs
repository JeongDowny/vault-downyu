import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from "node:fs";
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

// ── T13: supersede 후보 탐지 + 확인 큐 ──────────────────────────────

// supersede-queue.jsonl은 homedir() 기준 경로라 실제 $HOME을 건드리지 않도록
// 매 테스트마다 임시 HOME으로 격리한다.
async function withFakeHome(fn) {
  const fakeHome = mkdtempSync(join(tmpdir(), "vd-home-"));
  const original = process.env.HOME;
  process.env.HOME = fakeHome;
  try { return await fn(fakeHome); } finally { process.env.HOME = original; }
}

function readQueueLines(fakeHome) {
  const p = join(fakeHome, ".claude", "vault-downy", "supersede-queue.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

test("T13: 동일 canonical project + 코사인>0.6 과거 committed 노트 → 큐에 후보 기록", async () => {
  await withFakeHome(async (fakeHome) => {
    const { d, c, idx } = await freshFull();
    // 벡터: old=[1,0], new=[0.7, sqrt(1-0.49)] → cosine 0.7 (0.6 초과, 0.9 미만 — dedup 아님)
    const vecMap = {
      "결제는 헥토로 결정": [1, 0],
      "결제는 토스로 변경 결정": [0.7, Math.sqrt(1 - 0.49)],
    };
    const embedFn = async (t) => vecMap[t] || [0, 1];
    await idx.rebuild(
      [{ id: "old-hecto", gist: "결제는 헥토로 결정", verbatim: "", tags: [], modality: "committed", scope: { project: "dnd-web" } }],
      embedFn
    );
    writeFileSync(join(d, "notes", "old-hecto.md"),
      "---\nid: old-hecto\nmodality: committed\nscope:\n  project: dnd-web\ntags: []\n---\n\n## gist\n결제는 헥토로 결정\n", "utf8");

    const cand = await import("../lib/candidates.mjs?" + Math.random());
    cand.append({ text: "토스로 바꾼다", session: "s1", cwd: "/somewhere/dnd-web" });

    const n = await c.run({
      extractFn: async () => [{ gist: "결제는 토스로 변경 결정", verbatim: "결제 수단을 토스로 변경", modality: "committed", tags: [] }],
      embedFn,
    });
    assert.equal(n, 1, "새 노트 1건 작성");

    const lines = readQueueLines(fakeHome);
    assert.equal(lines.length, 1, "supersede 후보 1건 기록돼야 함");
    assert.equal(lines[0].candidate_old_id, "old-hecto");
    assert.ok(lines[0].score > 0.6, "score는 0.6 초과여야 함");
    assert.ok(lines[0].new_id, "new_id 포함");
  });
});

test("T13: 다른 canonical project면 후보 기록 안 함", async () => {
  await withFakeHome(async (fakeHome) => {
    const { d, c, idx } = await freshFull();
    const vecMap = {
      "결제는 헥토로 결정": [1, 0],
      "결제는 토스로 변경 결정": [0.7, Math.sqrt(1 - 0.49)],
    };
    const embedFn = async (t) => vecMap[t] || [0, 1];
    await idx.rebuild(
      [{ id: "old-hecto", gist: "결제는 헥토로 결정", verbatim: "", tags: [], modality: "committed", scope: { project: "dnd-web" } }],
      embedFn
    );
    writeFileSync(join(d, "notes", "old-hecto.md"),
      "---\nid: old-hecto\nmodality: committed\nscope:\n  project: dnd-web\ntags: []\n---\n\n## gist\n결제는 헥토로 결정\n", "utf8");

    const cand = await import("../lib/candidates.mjs?" + Math.random());
    // 다른 project(finance-dashboard) — dnd-web과 매칭되면 안 됨
    cand.append({ text: "토스로 바꾼다", session: "s1", cwd: "/other/finance-dashboard" });

    await c.run({
      extractFn: async () => [{ gist: "결제는 토스로 변경 결정", verbatim: "결제 수단을 토스로 변경", modality: "committed", tags: [] }],
      embedFn,
    });

    assert.equal(readQueueLines(fakeHome).length, 0, "다른 project면 후보 기록 안 됨");
  });
});

test("T13: 이미 superseded_by 있는 과거 노트는 후보 비교 대상에서 제외", async () => {
  await withFakeHome(async (fakeHome) => {
    const { d, c, idx } = await freshFull();
    const vecMap = {
      "결제는 헥토로 결정": [1, 0],
      "결제는 토스로 변경 결정": [0.7, Math.sqrt(1 - 0.49)],
    };
    const embedFn = async (t) => vecMap[t] || [0, 1];
    await idx.rebuild(
      [{ id: "old-hecto", gist: "결제는 헥토로 결정", verbatim: "", tags: [], modality: "committed", scope: { project: "dnd-web" }, supersededBy: "already-new" }],
      embedFn
    );
    writeFileSync(join(d, "notes", "old-hecto.md"), "---\nid: old-hecto\n---\n\n## gist\n결제는 헥토로 결정\n", "utf8");

    const cand = await import("../lib/candidates.mjs?" + Math.random());
    cand.append({ text: "토스로 바꾼다", session: "s1", cwd: "/somewhere/dnd-web" });
    await c.run({
      extractFn: async () => [{ gist: "결제는 토스로 변경 결정", verbatim: "결제 수단을 토스로 변경", modality: "committed", tags: [] }],
      embedFn,
    });

    assert.equal(readQueueLines(fakeHome).length, 0, "이미 superseded인 노트는 재후보 대상 아님");
  });
});

test("markSuperseded: superseded_by 필드 없으면 추가", async () => {
  const { c } = await fresh();
  const d = mkdtempSync(join(tmpdir(), "vd-note-"));
  const p = join(d, "old.md");
  writeFileSync(p, "---\nid: old\ntags: []\n---\n\n## gist\n낡은 결정\n", "utf8");
  c.markSuperseded(p, "20260706-new-decision");
  const text = readFileSync(p, "utf8");
  assert.match(text, /superseded_by: 20260706-new-decision/);
});

test("markSuperseded: 기존 superseded_by 있으면 갱신(중복 라인 생성 안 함)", async () => {
  const { c } = await fresh();
  const d = mkdtempSync(join(tmpdir(), "vd-note-"));
  const p = join(d, "old.md");
  writeFileSync(p, "---\nid: old\nsuperseded_by: prev-id\ntags: []\n---\n\n## gist\n낡은 결정\n", "utf8");
  c.markSuperseded(p, "20260706-new-decision");
  const text = readFileSync(p, "utf8");
  const matches = text.match(/superseded_by:/g);
  assert.equal(matches.length, 1, "필드가 중복되면 안 됨");
  assert.match(text, /superseded_by: 20260706-new-decision/);
});

// ── T14: 세션당 예산 상한 ────────────────────────────────────────

test("T14: 세션당 예산(BUDGET) 초과분은 쓰지 않음", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  process.env.VAULT_DOWNY_VAULT = d;
  process.env.VAULT_DOWNY_CONSOLIDATE_BUDGET = "3";
  mkdirSync(join(d, "notes"), { recursive: true });
  try {
    const c = await import("../lib/consolidate.mjs?budget" + Math.random());
    const notes = Array.from({ length: 5 }, (_, i) => ({
      gist: `결정사항 ${i}`, verbatim: `결정사항 ${i} 확정`, modality: "committed", tags: [],
    }));
    // 서로 직교하는 벡터로 0.9 근접중복에 걸리지 않게 함
    const embedFn = async (t) => {
      const i = Number(t.match(/\d+/)[0]);
      const v = new Array(6).fill(0); v[i % 6] = 1; return v;
    };
    const { written, total } = await c.consolidateCandidates({
      candTexts: ["x"],
      extractFn: async () => notes,
      embedFn,
    });
    assert.equal(written.length, 3, "예산(3) 초과분은 쓰지 않아야 함");
    assert.equal(total, 5, "total은 추출된 전체 개수 유지");
  } finally {
    delete process.env.VAULT_DOWNY_CONSOLIDATE_BUDGET;
  }
});

// ── 배선: loadIndex().corrupted → recoverIndex ──────────────────

test("loadDedupState: 손상된 인덱스 → recoverIndex로 복구 후 state 구성", async () => {
  const { d, c, idx } = await freshFull();
  const embedFn = async () => [1, 0];
  writeFileSync(join(d, "notes", "a.md"),
    "---\nid: a\nmodality: committed\ntags: []\n---\n\n## gist\n복구 대상 노트\n", "utf8");
  await idx.rebuild([{ id: "a", gist: "복구 대상 노트", verbatim: "", tags: [], modality: "committed" }], embedFn);

  // vectors.bin을 의도적으로 손상(길이 불일치)시켜 loadIndex()가 corrupted:true를 반환하게 함
  const vecPath = join(d, ".derived", "vectors.bin");
  writeFileSync(vecPath, Buffer.alloc(3)); // dim*4바이트 배수가 아닌 임의 길이

  const state = await c.loadDedupState(embedFn);
  assert.ok(state.gists.includes("복구 대상 노트"), "recoverIndex로 재구성된 state여야 함");
});

test("loadDedupState: 복구 실패 시 에러 throw(안전 중단)", async () => {
  const { d, idx } = await freshFull();
  const c = await import("../lib/consolidate.mjs?failrecover" + Math.random());
  const embedFn = async () => [1, 0];
  writeFileSync(join(d, "notes", "a.md"),
    "---\nid: a\nmodality: committed\ntags: []\n---\n\n## gist\n복구 대상 노트\n", "utf8");
  await idx.rebuild([{ id: "a", gist: "복구 대상 노트", verbatim: "", tags: [], modality: "committed" }], embedFn);
  writeFileSync(join(d, ".derived", "vectors.bin"), Buffer.alloc(3));

  const failingEmbed = async () => { throw new Error("embed backend down"); };
  await assert.rejects(() => c.loadDedupState(failingEmbed), /embed backend down/);
});
