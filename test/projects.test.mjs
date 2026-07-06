import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// projects.mjs는 로드 시점 캐시가 없어 매 테스트 순수 함수 호출로 검증 가능.
const {
  loadRegistry,
  buildAliasIndex,
  resolveProject,
  normalizeLabel,
} = await import("../lib/projects.mjs");

test("normalizeLabel: 번호 프리픽스 제거 + 소문자화", () => {
  assert.equal(normalizeLabel("15_dnd-web"), "dnd-web");
  assert.equal(normalizeLabel("DND"), "dnd");
  assert.equal(normalizeLabel("  08_enter-message  "), "enter-message");
});

test("resolveProject: dnd-web 계열 alias 전부 canonical로 정규화", () => {
  const registry = loadRegistry();
  const aliasIndex = buildAliasIndex(registry);
  const inputs = ["15_dnd-web", "dnd-web", "01_dnd", "dnd", "dnd제안서"];
  for (const input of inputs) {
    assert.equal(
      resolveProject(input, { registry, aliasIndex }),
      "dnd-web",
      `${input} -> dnd-web 이어야 함`
    );
  }
});

test("resolveProject: enter-message 계열 alias 전부 canonical로 정규화", () => {
  const registry = loadRegistry();
  const aliasIndex = buildAliasIndex(registry);
  const inputs = ["08_enter-message", "enter-message"];
  for (const input of inputs) {
    assert.equal(resolveProject(input, { registry, aliasIndex }), "enter-message");
  }
});

test("resolveProject: 번호 프리픽스만 다른 미등록 alias도 일반 규칙으로 정규화", () => {
  // taiwan_pcc_award는 별도 alias 없이 canonical key만 등록돼 있음 —
  // 프리픽스 제거 일반 규칙만으로 매칭돼야 한다.
  const registry = loadRegistry();
  const aliasIndex = buildAliasIndex(registry);
  assert.equal(resolveProject("03_taiwan_pcc_award", { registry, aliasIndex }), "taiwan_pcc_award");
  assert.equal(resolveProject("18_k-dia", { registry, aliasIndex }), "k-dia");
});

test("resolveProject: 미매칭 scope는 null", () => {
  const registry = loadRegistry();
  const aliasIndex = buildAliasIndex(registry);
  assert.equal(resolveProject("존재하지-않는-프로젝트", { registry, aliasIndex }), null);
});

test("resolveProject: 절대경로가 등록된 project.paths 하위면 canonical 매칭", () => {
  const registry = {
    projects: {
      foo: { aliases: [], paths: ["/tmp/vault-downy-test/foo-project"], subscopes: [] },
    },
  };
  const aliasIndex = buildAliasIndex(registry);
  assert.equal(
    resolveProject("/tmp/vault-downy-test/foo-project/sub/dir", { registry, aliasIndex }),
    "foo"
  );
  assert.equal(resolveProject("/tmp/vault-downy-test/foo-project", { registry, aliasIndex }), "foo");
});

test("resolveProject: paths 불일치 시 basename을 scope 라벨처럼 재시도(폴백)", () => {
  // paths가 비어있는 현재 레지스트리 상태에서도 cwd 절대경로를 바로 활용할 수 있어야 한다.
  const registry = loadRegistry();
  const aliasIndex = buildAliasIndex(registry);
  assert.equal(
    resolveProject("/Users/someone/source/15_dnd-web", { registry, aliasIndex }),
    "dnd-web"
  );
});

test("resolveProject: 절대경로도 alias도 아무것도 안 맞으면 null", () => {
  const registry = loadRegistry();
  const aliasIndex = buildAliasIndex(registry);
  assert.equal(
    resolveProject("/Users/someone/source/completely-unknown-thing", { registry, aliasIndex }),
    null
  );
});

test("resolveProject: 빈 문자열/비문자열 입력은 null", () => {
  assert.equal(resolveProject(""), null);
  assert.equal(resolveProject(null), null);
  assert.equal(resolveProject(undefined), null);
});

test("loadRegistry: ~/.claude/vault-downy/projects.yaml 오버라이드 병합", async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), "vault-downy-home-"));
  const overrideDir = join(fakeHome, ".claude", "vault-downy");
  mkdirSync(overrideDir, { recursive: true });
  writeFileSync(
    join(overrideDir, "projects.yaml"),
    [
      "projects:",
      "  dnd-web:",
      "    aliases: [dnd웹]",
      "    paths: [/Users/tester/source/dnd-web]",
      "    subscopes: []",
      "  new-project:",
      "    aliases: [np]",
      "    paths: []",
      "    subscopes: []",
      "",
    ].join("\n")
  );

  const originalHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    const registry = loadRegistry();
    // 기존 dnd-web alias(dnd)와 오버라이드 alias(dnd웹)가 합쳐져야 함
    assert.ok(registry.projects["dnd-web"].aliases.includes("dnd"));
    assert.ok(registry.projects["dnd-web"].aliases.includes("dnd웹"));
    assert.deepEqual(registry.projects["dnd-web"].paths, ["/Users/tester/source/dnd-web"]);
    // 오버라이드에만 있는 신규 프로젝트도 병합돼야 함
    assert.ok(registry.projects["new-project"]);
    assert.deepEqual(registry.projects["new-project"].aliases, ["np"]);

    const aliasIndex = buildAliasIndex(registry);
    assert.equal(resolveProject("dnd웹", { registry, aliasIndex }), "dnd-web");
    assert.equal(resolveProject("np", { registry, aliasIndex }), "new-project");
    assert.equal(
      resolveProject("/Users/tester/source/dnd-web/deep/path", { registry, aliasIndex }),
      "dnd-web"
    );
  } finally {
    process.env.HOME = originalHome;
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
