import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vectorsPath, metaPath } from "../lib/config.mjs";

async function fresh() {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  process.env.VAULT_DOWNY_VAULT = d;
  return await import("../lib/index.mjs?" + Math.random());
}

async function freshWithNotesDir() {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  process.env.VAULT_DOWNY_VAULT = d;
  mkdirSync(join(d, "notes"), { recursive: true });
  return { d, idx: await import("../lib/index.mjs?" + Math.random()) };
}

test("코사인 순위", async () => {
  const idx = await fresh();
  await idx.rebuild(
    [{ id: "a", path: "/a", created: "c", origin: "user-originated", scope: {}, tags: [], gist: "g1", verbatim: "" },
     { id: "b", path: "/b", created: "c", origin: "user-originated", scope: {}, tags: [], gist: "g2", verbatim: "" }],
    async (t) => (t.includes("g1") ? [1, 0] : [0, 1])
  );
  const loaded = idx.loadIndex();
  const top = idx.cosineTopK([1, 0], loaded, 2);
  assert.equal(top[0].i, 0);
  assert.ok(top[0].score > top[1].score);
});

test("빈 인덱스", async () => {
  const idx = await fresh();
  const loaded = idx.loadIndex();
  assert.deepEqual(idx.cosineTopK([1, 0], loaded, 3), []);
});

test("rebuild: meta에 modality 포함", async () => {
  const idx = await fresh();
  await idx.rebuild(
    [{ id: "a", path: "/a", created: "c", origin: "user-originated", modality: "exploring", scope: {}, tags: [], gist: "g1", verbatim: "" }],
    async () => [1, 0]
  );
  const loaded = idx.loadIndex();
  assert.equal(loaded.meta[0].modality, "exploring", "meta에 modality 저장");
});

test("Float32 byteOffset 미정렬 버퍼 안전 로드 (dim=2 소형 파일)", async () => {
  // Node Buffer 풀링으로 byteOffset이 4의 배수가 아닐 때 Float32Array 생성이
  // RangeError를 던지는 문제를 buf.buffer.slice()로 복사해 방어하는지 검증
  const idx = await fresh();
  await idx.rebuild(
    [{ id: "x", path: "/x", created: "c", origin: "user-originated", scope: {}, tags: [], gist: "tiny", verbatim: "" }],
    async () => [1, 0]
  );
  let loaded;
  assert.doesNotThrow(() => { loaded = idx.loadIndex(); });
  const top = idx.cosineTopK([1, 0], loaded, 1);
  assert.equal(top.length, 1);
  assert.ok(top[0].score > 0.99, "코사인 유사도가 1에 근접해야 함");
});

// ── T2: 원자쓰기 + 파손 복구 ──────────────────────────────────────

test("T2: saveIndex는 원자쓰기 — 완료 후 .tmp 잔존 파일이 없어야 함", async () => {
  const idx = await fresh();
  await idx.rebuild(
    [{ id: "a", path: "/a", created: "c", scope: {}, tags: [], gist: "g1", verbatim: "" }],
    async () => [1, 0]
  );
  assert.ok(existsSync(vectorsPath()), "vectors.bin 존재");
  assert.ok(existsSync(metaPath()), "meta.jsonl 존재");
  assert.ok(existsSync(`${vectorsPath()}.dim`), "dim 파일 존재");
  assert.ok(existsSync(`${vectorsPath()}.mu`), "mu 파일 존재");
  assert.ok(!existsSync(`${vectorsPath()}.tmp`), "vectors.bin.tmp 잔존 없음");
  assert.ok(!existsSync(`${metaPath()}.tmp`), "meta.jsonl.tmp 잔존 없음");
  // 정상 라운드트립 재확인
  const loaded = idx.loadIndex();
  assert.equal(loaded.meta.length, 1);
  assert.equal(loaded.meta[0].id, "a");
});

test("T2: meta.jsonl 한 줄 고의 손상 후 로드 — 손상행 skip, 정렬 유지, throw 없음", async () => {
  const idx = await fresh();
  await idx.rebuild(
    [
      { id: "a", path: "/a", created: "c", scope: {}, tags: [], gist: "g1", verbatim: "" },
      { id: "b", path: "/b", created: "c", scope: {}, tags: [], gist: "g2", verbatim: "" },
      { id: "c", path: "/c", created: "c", scope: {}, tags: [], gist: "g3", verbatim: "" },
    ],
    async (t) => (t.includes("g1") ? [1, 0, 0] : t.includes("g2") ? [0, 1, 0] : [0, 0, 1])
  );
  // meta.jsonl 두 번째 줄(b)을 고의로 손상시킨다
  const lines = readFileSync(metaPath(), "utf8").split("\n").filter((l) => l.trim());
  lines[1] = "{ 이건 깨진 JSON 이다";
  writeFileSync(metaPath(), lines.join("\n") + "\n");

  let loaded;
  assert.doesNotThrow(() => { loaded = idx.loadIndex(); });
  assert.equal(loaded.meta.length, 2, "손상행만 skip되고 나머지 2개는 남아야 함");
  assert.deepEqual(loaded.meta.map((m) => m.id), ["a", "c"], "손상되지 않은 a,c만 남고 정렬 유지");

  // a로 쿼리하면 (b 제거로 정렬이 밀리지 않고) 여전히 a가 최상위여야 함 — 압축 후 정렬 검증
  const top = idx.cosineTopK([1, 0, 0], loaded, 2);
  assert.equal(loaded.meta[top[0].i].id, "a");
  assert.ok(top[0].score > top[1].score);
});

test("T2: vectors.bin 길이 불일치 감지 시 안전 폴백(빈 인덱스, throw 없음)", async () => {
  const idx = await fresh();
  await idx.rebuild(
    [{ id: "a", path: "/a", created: "c", scope: {}, tags: [], gist: "g1", verbatim: "" }],
    async () => [1, 0, 0]
  );
  // vectors.bin 뒤에 임의 바이트를 덧붙여 길이 불일치(파손) 유발
  appendFileSync(vectorsPath(), Buffer.from([1, 2, 3]));

  let loaded;
  assert.doesNotThrow(() => { loaded = idx.loadIndex(); });
  assert.equal(loaded.meta.length, 0, "손상 감지 시 빈 인덱스로 폴백");
  assert.equal(loaded.corrupted, true, "손상 플래그로 호출자가 recoverIndex 유도 가능");
});

test("T2: recoverIndex — notes/에서 재임베딩해 파손된 인덱스를 복구", async () => {
  const { d, idx } = await freshWithNotesDir();
  writeFileSync(
    join(d, "notes", "n1.md"),
    "---\nid: n1\ntags: []\n---\n\n## gist\n복구 대상 노트\n",
    "utf8"
  );
  await idx.rebuild(
    [{ id: "n1", path: join(d, "notes", "n1.md"), created: "c", scope: {}, tags: [], gist: "복구 대상 노트", verbatim: "" }],
    async () => [1, 0]
  );
  // 인덱스 파손 유발
  appendFileSync(vectorsPath(), Buffer.from([9, 9, 9, 9, 9]));
  assert.equal(idx.loadIndex().corrupted, true);

  const recovered = await idx.recoverIndex(async () => [1, 0]);
  assert.equal(recovered.meta.length, 1, "notes/를 재스캔해 인덱스 재생성");
  assert.equal(recovered.meta[0].id, "n1");
  assert.equal(recovered.corrupted, undefined, "복구 후에는 손상 플래그 없음");
});

// ── T11: mean-centering ──────────────────────────────────────────

test("T11: mu가 dim 길이의 Float32 벡터로 저장·로드된다(라운드트립)", async () => {
  const idx = await fresh();
  await idx.rebuild(
    [
      { id: "a", path: "/a", created: "c", scope: {}, tags: [], gist: "g1", verbatim: "" },
      { id: "b", path: "/b", created: "c", scope: {}, tags: [], gist: "g2", verbatim: "" },
    ],
    async (t) => (t.includes("g1") ? [1, 0, 0] : [0, 1, 0])
  );
  const loaded = idx.loadIndex();
  assert.ok(loaded.mu, "mu가 로드되어야 함");
  assert.equal(loaded.mu.length, 3);
  // 두 벡터 모두 이미 정규화된 단위벡터([1,0,0],[0,1,0]) → 평균은 [0.5,0.5,0]
  assert.ok(Math.abs(loaded.mu[0] - 0.5) < 1e-5);
  assert.ok(Math.abs(loaded.mu[1] - 0.5) < 1e-5);
  assert.ok(Math.abs(loaded.mu[2]) < 1e-5);
});

test("T11: mean-centering 후 anisotropy 편향 성분 제거 — 무관 쌍의 부풀려진 코사인이 낮아진다", async () => {
  const idx = await fresh();
  // e0 방향으로 쏠린(anisotropic) 코퍼스: 배경 노트 4개 + 서로 무관한 노트 A,B
  // A,B는 공통 성분(x축=1)을 공유하지만 실제로는 무관한 내용이라고 가정한다.
  await idx.rebuild(
    [
      { id: "bg1", path: "/1", created: "c", scope: {}, tags: [], gist: "bg1", verbatim: "" },
      { id: "bg2", path: "/2", created: "c", scope: {}, tags: [], gist: "bg2", verbatim: "" },
      { id: "bg3", path: "/3", created: "c", scope: {}, tags: [], gist: "bg3", verbatim: "" },
      { id: "bg4", path: "/4", created: "c", scope: {}, tags: [], gist: "bg4", verbatim: "" },
      { id: "A", path: "/A", created: "c", scope: {}, tags: [], gist: "A", verbatim: "" },
      { id: "B", path: "/B", created: "c", scope: {}, tags: [], gist: "B", verbatim: "" },
    ],
    async (t) => {
      if (t === "bg1") return [1, 0.05, 0];
      if (t === "bg2") return [1, -0.05, 0];
      if (t === "bg3") return [1, 0, 0.05];
      if (t === "bg4") return [1, 0, -0.05];
      if (t === "A") return [1, 0.05, 0];
      return [1, 0, 0.05]; // B
    }
  );
  const withMu = idx.loadIndex();
  const scoreCentered = idx.cosineTopK([1, 0.05, 0], withMu, withMu.meta.length)
    .find((s) => withMu.meta[s.i].id === "B").score;

  // mu 파일을 지워 "구 인덱스(센터링 없음)" 상황을 재현 — 동일 데이터, 변환만 다름
  const { unlinkSync } = await import("node:fs");
  unlinkSync(`${vectorsPath()}.mu`);
  const withoutMu = idx.loadIndex();
  assert.equal(withoutMu.mu, null, "mu 파일 없으면 센터링 skip");
  const scoreRaw = idx.cosineTopK([1, 0.05, 0], withoutMu, withoutMu.meta.length)
    .find((s) => withoutMu.meta[s.i].id === "B").score;

  assert.ok(
    scoreCentered < scoreRaw,
    `mean-centering 후 무관 쌍(A,B) 코사인이 낮아져야 함 (raw=${scoreRaw}, centered=${scoreCentered})`
  );
});

test("T11: 쿼리·인덱스 양쪽에 동일 변환 적용 — 센터링 후에도 자기 자신과의 유사도는 최대", async () => {
  const idx = await fresh();
  const vecA = [1, 0.05, 0];
  await idx.rebuild(
    [
      { id: "bg1", path: "/1", created: "c", scope: {}, tags: [], gist: "bg1", verbatim: "" },
      { id: "bg2", path: "/2", created: "c", scope: {}, tags: [], gist: "bg2", verbatim: "" },
      { id: "A", path: "/A", created: "c", scope: {}, tags: [], gist: "A", verbatim: "" },
    ],
    async (t) => {
      if (t === "bg1") return [1, -0.05, 0.02];
      if (t === "bg2") return [1, 0.02, -0.05];
      return vecA; // A
    }
  );
  const loaded = idx.loadIndex();
  assert.ok(loaded.mu, "센터링 적용 코퍼스");
  const top = idx.cosineTopK(vecA, loaded, 1);
  assert.equal(loaded.meta[top[0].i].id, "A", "쿼리와 인덱스에 동일 변환이 적용돼야 자기 자신이 최상위");
  assert.ok(top[0].score > 0.999, "동일 변환이면 자기 자신과의 코사인은 1에 근접");
});
