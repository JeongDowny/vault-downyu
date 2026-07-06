import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("logRetrieval — jsonl 파일 append, 디렉터리 자동생성", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-met-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const { logRetrieval } = await import("../lib/metrics.mjs?" + Math.random());
  logRetrieval({ corpus_size: 10, candidates: [{ id: "a", score: 0.9 }], injected_ids: ["a"] });
  const p = join(d, ".derived", "retrieval.jsonl");
  assert.ok(existsSync(p));
  const line = JSON.parse(readFileSync(p, "utf8").trim());
  assert.ok(line.ts);
  assert.equal(line.corpus_size, 10);
});

test("logCapture — jsonl 파일 append", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-met2-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const { logCapture } = await import("../lib/metrics.mjs?" + Math.random());
  logCapture({ session: "s1", written: ["id1"], dedup_skipped: 0 });
  const p = join(d, ".derived", "capture.jsonl");
  assert.ok(existsSync(p));
  const line = JSON.parse(readFileSync(p, "utf8").trim());
  assert.deepEqual(line.written, ["id1"]);
});

test("logRetrieval — 예외 안 남 (fail-silent)", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-met3-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const { logRetrieval } = await import("../lib/metrics.mjs?" + Math.random());
  assert.doesNotThrow(() => logRetrieval({ corpus_size: 0 }));
});

test("logRetrieval — T9 확장 스키마 필드(cwd/project/prompt_head/raw_top30/candidates/empty) 그대로 기록", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-met4-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const { logRetrieval } = await import("../lib/metrics.mjs?" + Math.random());
  logRetrieval({
    cwd: "/repos/dnd-web",
    project: "dnd-web",
    prompt_head: "결정 사항 확인",
    corpus_size: 2,
    raw_top30: [{ id: "a", raw: 0.9 }],
    candidates: [{ id: "a", raw: 0.9, weighted: 0.9 }],
    injected_ids: ["a"],
    empty: false,
  });
  const p = join(d, ".derived", "retrieval.jsonl");
  const line = JSON.parse(readFileSync(p, "utf8").trim());
  assert.equal(line.cwd, "/repos/dnd-web");
  assert.equal(line.project, "dnd-web");
  assert.equal(line.prompt_head, "결정 사항 확인");
  assert.deepEqual(line.raw_top30, [{ id: "a", raw: 0.9 }]);
  assert.deepEqual(line.candidates, [{ id: "a", raw: 0.9, weighted: 0.9 }]);
  assert.equal(line.empty, false);
});

// ── T14 로그 회전 ────────────────────────────────────────────

test("logRetrieval — T14 크기 초과 시 retrieval-<날짜>.jsonl.archive로 롤오버", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-met5-"));
  process.env.VAULT_DOWNY_VAULT = d;
  process.env.VAULT_DOWNY_RETRIEVAL_LOG_MAX_BYTES = "10"; // 첫 줄만으로도 즉시 초과되도록 최소화
  try {
    const { logRetrieval } = await import("../lib/metrics.mjs?" + Math.random());
    logRetrieval({ corpus_size: 1, tag: "first" });
    logRetrieval({ corpus_size: 2, tag: "second" }); // 두 번째 호출에서 크기 초과 감지 → 롤오버
    const today = new Date().toISOString().slice(0, 10);
    const archivePath = join(d, ".derived", `retrieval-${today}.jsonl.archive`);
    assert.ok(existsSync(archivePath), "아카이브 파일 생성됨");
    const archived = readFileSync(archivePath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(archived.length, 1);
    assert.equal(archived[0].tag, "first");
    const current = readFileSync(join(d, ".derived", "retrieval.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(current.length, 1, "롤오버 후 새 파일은 최신 줄만 가짐");
    assert.equal(current[0].tag, "second");
  } finally {
    delete process.env.VAULT_DOWNY_RETRIEVAL_LOG_MAX_BYTES;
  }
});

test("logRetrieval — T14 기간 초과(첫 줄 ts 30일 초과) 시 롤오버", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-met6-"));
  process.env.VAULT_DOWNY_VAULT = d;
  mkdirSync(join(d, ".derived"), { recursive: true });
  const oldTs = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(); // 40일 전(기본 30일 초과)
  writeFileSync(join(d, ".derived", "retrieval.jsonl"), JSON.stringify({ ts: oldTs, tag: "old" }) + "\n");
  const { logRetrieval } = await import("../lib/metrics.mjs?" + Math.random());
  logRetrieval({ corpus_size: 1, tag: "new" });
  const today = new Date().toISOString().slice(0, 10);
  const archivePath = join(d, ".derived", `retrieval-${today}.jsonl.archive`);
  assert.ok(existsSync(archivePath), "기간 초과로 아카이브 생성됨");
  const archived = JSON.parse(readFileSync(archivePath, "utf8").trim());
  assert.equal(archived.tag, "old");
  const current = JSON.parse(readFileSync(join(d, ".derived", "retrieval.jsonl"), "utf8").trim());
  assert.equal(current.tag, "new");
});

test("logRetrieval — 크기/기간 정상 범위면 롤오버 없음", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-met7-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const { logRetrieval } = await import("../lib/metrics.mjs?" + Math.random());
  logRetrieval({ corpus_size: 1, tag: "a" });
  logRetrieval({ corpus_size: 2, tag: "b" });
  const today = new Date().toISOString().slice(0, 10);
  assert.ok(!existsSync(join(d, ".derived", `retrieval-${today}.jsonl.archive`)), "정상 범위면 아카이브 없음");
  const lines = readFileSync(join(d, ".derived", "retrieval.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2, "두 줄 다 같은 파일에 누적됨");
});

test("consolidate — content_hash frontmatter 포함", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-ch-"));
  process.env.VAULT_DOWNY_VAULT = d;
  mkdirSync(join(d, "notes"), { recursive: true });
  const cand = await import("../lib/candidates.mjs?" + Math.random());
  const c = await import("../lib/consolidate.mjs?" + Math.random());
  cand.append({ text: "결정", session: "s1", cwd: "/x", originHint: "user-originated" });
  await c.run({
    extractFn: async () => [{ gist: "해시테스트", verbatim: "해시원문", type: "decision", tags: [] }],
    embedFn: async () => [1, 0],
  });
  const { readdirSync, readFileSync } = await import("node:fs");
  const fname = readdirSync(join(d, "notes"))[0];
  const content = readFileSync(join(d, "notes", fname), "utf8");
  assert.ok(content.includes("content_hash:"), "content_hash frontmatter 존재");
});
