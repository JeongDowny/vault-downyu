import { test } from "node:test";
import assert from "node:assert";
import { parseNote, noteEmbedText } from "../lib/schema.mjs";

const NOTE = `---
id: n1
created: 2026-06-26T14:03:11+09:00
origin: user-originated
scope:
  project: quant-agent-kr
tags: [decision, claude-code]
type: decision
valid_until: null
---

## verbatim
> 무거운 캡처는 SessionEnd 배치로.

## gist
캡처 게이트를 SessionEnd 1회 배치로 결정.
`;

test("기본 파싱 — origin/type은 죽은 축이라 잔존해도 무시된다", () => {
  const n = parseNote(NOTE, "/x/a.md");
  assert.equal(n.id, "n1");
  assert.equal(n.origin, undefined, "origin 필드는 더 이상 파싱되지 않아야 함");
  assert.equal(n.type, undefined, "type 필드는 더 이상 파싱되지 않아야 함");
  assert.equal(n.scope.project, "quant-agent-kr");
  assert.deepEqual(n.tags, ["decision", "claude-code"]);
  assert.equal(n.validUntil, null);
  assert.ok(n.verbatim.includes("SessionEnd 배치"));
  assert.ok(n.gist.includes("1회 배치로 결정"));
});

test("블록 리스트 태그 + 키순서 무관 + 따옴표", () => {
  const t = `---\ntags:\n  - x\n  - y\nid: "n2"\norigin: model-only\n---\n\n## gist\ng\n`;
  const n = parseNote(t, "/x/n.md");
  assert.equal(n.id, "n2");
  assert.deepEqual(n.tags, ["x", "y"]);
  assert.equal(n.verbatim, "");
});

test("parseNote: modality 파싱", () => {
  const t = `---\nid: m1\norigin: user-originated\nmodality: exploring\ntags: []\n---\n\n## gist\n드리즐 써야되나\n`;
  const n = parseNote(t, "/x/m1.md");
  assert.equal(n.modality, "exploring");
});

test("parseNote: modality 없으면 committed 기본값", () => {
  const t = `---\nid: m2\norigin: user-originated\ntags: []\n---\n\n## gist\n헥토로 결정\n`;
  const n = parseNote(t, "/x/m2.md");
  assert.equal(n.modality, "committed");
});

// ── T13: superseded_by / valid_until 파싱 (w3-retrieve의 말단필터가 이 필드를 읽음) ──

test("parseNote: superseded_by 파싱", () => {
  const t = `---\nid: n4\nsuperseded_by: 20260706-new-note\ntags: []\n---\n\n## gist\n낡은 결정\n`;
  const n = parseNote(t, "/x/n4.md");
  assert.equal(n.supersededBy, "20260706-new-note");
});

test("parseNote: superseded_by 없으면 null", () => {
  const t = `---\nid: n5\ntags: []\n---\n\n## gist\n최신 결정\n`;
  const n = parseNote(t, "/x/n5.md");
  assert.equal(n.supersededBy, null);
});

test("parseNote: valid_until 파싱", () => {
  const t = `---\nid: n6\nvalid_until: 2026-12-31\ntags: []\n---\n\n## gist\n한시적 결정\n`;
  const n = parseNote(t, "/x/n6.md");
  assert.equal(n.validUntil, "2026-12-31");
});

test("noteEmbedText: gist 우선 + verbatim 발췌 절단", () => {
  const t = `---\nid: n3\norigin: user-originated\ntags: []\n---\n\n## verbatim\n${"가".repeat(5000)}\n\n## gist\n짧은요약\n`;
  const n = parseNote(t, "/x/n3.md");
  const e = noteEmbedText(n);
  assert.ok(e.length <= 6000);
  assert.ok(e.startsWith("짧은요약"));
  assert.ok(e.length < 5000 + 200); // verbatim 통째가 아니라 1000자 발췌
});
