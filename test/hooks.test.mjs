import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("capture 신호 있으면 적재, 잡담 스킵", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const tp = join(d, "t.jsonl");
  // 40자+ 발화 → 새 gate 공식(길이 기반 broad admit)으로 통과
  writeFileSync(tp, JSON.stringify({ type: "user", message: { role: "user", content: "앞으로 결제는 헥토로 가기로 결정했으며 다른 PG사는 검토하지 않기로 함" } }));
  const cap = await import("../hooks/capture.mjs?" + Math.random());
  await cap.run(JSON.stringify({ transcript_path: tp, session_id: "s1", cwd: "/x" }));
  const cand = await import("../lib/candidates.mjs?" + Math.random());
  assert.equal(cand.loadAll().length, 1);
});

test("capture bad input fail-open", async () => {
  const cap = await import("../hooks/capture.mjs?" + Math.random());
  await cap.run("not json"); // throw 안 나야
});

// ── inject.mjs (T7/T9/T10) ────────────────────────────────────

test("inject: 순수 명령어 프롬프트는 인출 스킵 — embedFn 미호출·additionalContext 없음", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-inj-skip-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const inject = await import("../hooks/inject.mjs?" + Math.random());
  let called = false;
  const embedFn = async () => { called = true; return [1, 0]; };
  const out = await inject.run(JSON.stringify({ prompt: "커밋해줘", cwd: "/x" }), embedFn);
  const parsed = JSON.parse(out);
  assert.equal(called, false, "순수 명령어는 embedFn 호출 없이 스킵돼야 함");
  assert.ok(!parsed.hookSpecificOutput.additionalContext, "스킵 시 주입 없음");
  const rec = JSON.parse(readFileSync(join(d, ".derived", "retrieval.jsonl"), "utf8").trim());
  assert.equal(rec.empty, true);
});

test("inject: 정상 흐름 — T7 project 하드필터 폴백 + T9 로그 신규 필드", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-inj-run-"));
  process.env.VAULT_DOWNY_VAULT = d;
  const idxLib = await import("../lib/index.mjs?" + Math.random());
  idxLib.saveIndex(
    [[1, 0], [0.9, 0.4359]],
    [
      { id: "m1", path: "m1.md", created: "2026-01-01", modality: "committed", scope: { project: "dnd-web" }, tags: [], gist: "디디 결정", verbatim: "디디 관련 결정 원문", valid_until: null, superseded_by: null },
      { id: "m2", path: "m2.md", created: "2026-01-02", modality: "committed", scope: { project: "fin" }, tags: [], gist: "금융 결정", verbatim: "금융 결정 원문", valid_until: null, superseded_by: null },
    ]
  );
  const inject = await import("../hooks/inject.mjs?" + Math.random());
  const embedFn = async () => [1, 0];
  const out = await inject.run(
    JSON.stringify({ prompt: "디디 프로젝트 결정 사항이 뭐였는지 확인해야하는 상황임", cwd: "/repos/dnd-web" }),
    embedFn
  );
  const parsed = JSON.parse(out);
  assert.ok(parsed.hookSpecificOutput.additionalContext, "관련 노트가 주입돼야 함(풀 부족 시 전역 폴백)");
  const rec = JSON.parse(readFileSync(join(d, ".derived", "retrieval.jsonl"), "utf8").trim());
  assert.equal(rec.cwd, "/repos/dnd-web");
  assert.equal(rec.project, "dnd-web");
  assert.ok(Array.isArray(rec.raw_top30) && rec.raw_top30.length > 0);
  assert.ok(Array.isArray(rec.candidates));
  assert.equal(typeof rec.empty, "boolean");
  assert.ok(rec.prompt_head.length <= 200);
});

test("inject: loadIndex().corrupted 감지 시 recoverIndex로 자동 복구 후 정상 인출", async () => {
  const d = mkdtempSync(join(tmpdir(), "vd-inj-corrupt-"));
  process.env.VAULT_DOWNY_VAULT = d;
  mkdirSync(join(d, "notes"), { recursive: true });
  writeFileSync(
    join(d, "notes", "n1.md"),
    "---\nid: n1\ncreated: 2026-01-01\nmodality: committed\nscope:\n  project: dnd-web\ntags: []\nvalid_until: null\nsuperseded_by: null\n---\n## gist\n디디 결정\n## verbatim\n> 디디 결정 원문\n",
    "utf8"
  );
  const idxLib = await import("../lib/index.mjs?" + Math.random());
  const embedFn = async () => [1, 0];
  await idxLib.recoverIndex(embedFn); // notes/에서 정상 인덱스 최초 빌드

  const cfg = await import("../lib/config.mjs?" + Math.random());
  const buf = readFileSync(cfg.vectorsPath());
  writeFileSync(cfg.vectorsPath(), buf.subarray(0, buf.length - 1)); // 1바이트 잘라 길이 불일치(손상) 유발

  const inject = await import("../hooks/inject.mjs?" + Math.random());
  const out = await inject.run(
    JSON.stringify({ prompt: "디디 프로젝트 결정 확인해야 하는 상황인지 봐줘", cwd: "/repos/dnd-web" }),
    embedFn
  );
  const parsed = JSON.parse(out);
  const ctx = String(parsed.hookSpecificOutput.additionalContext || "");
  assert.ok(!ctx.includes("DEGRADED"), "손상 감지 후 recoverIndex로 복구돼 DEGRADED가 아니어야 함");
  assert.ok(ctx.includes("디디"), "복구된 인덱스에서 정상 인출됨");
});
