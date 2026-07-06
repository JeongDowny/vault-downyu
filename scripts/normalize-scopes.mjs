#!/usr/bin/env node
// 기존 노트의 scope.project 라벨을 canonical registry 키로 일괄 정규화하는 1회성 스크립트.
// 기본은 dry-run(변경 계획만 출력) — 실제 적용은 --apply 플래그가 있을 때만.
// 적용 시 원본은 .trash/normalize-scopes-<timestamp>/ 에 백업해 가역성을 보장한다.
//
// 사용법:
//   node scripts/normalize-scopes.mjs          # dry-run, 계획만 출력
//   node scripts/normalize-scopes.mjs --apply  # 실제 적용 + 백업
import { readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { notesDir, vaultDir } from "../lib/config.mjs";
import { parseNote } from "../lib/schema.mjs";
import { loadRegistry, buildAliasIndex, resolveProject } from "../lib/projects.mjs";

const APPLY = process.argv.includes("--apply");

function planChanges() {
  const registry = loadRegistry();
  const aliasIndex = buildAliasIndex(registry);

  let files = [];
  try {
    files = readdirSync(notesDir()).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }

  const plan = [];
  for (const f of files) {
    const path = join(notesDir(), f);
    let text;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    let note;
    try {
      note = parseNote(text, path);
    } catch {
      continue; // 프론트매터가 깨진 노트는 이 스크립트 책임 밖 — 스킵
    }
    const current = note.scope?.project;
    if (!current) continue; // project scope가 없는 노트(domain: general 등)는 대상 아님
    const canonical = resolveProject(current, { registry, aliasIndex });
    if (canonical && canonical !== current) {
      plan.push({ file: f, path, current, canonical });
    }
  }
  return plan;
}

function applyChanges(plan) {
  const trashDir = join(vaultDir(), ".trash", `normalize-scopes-${Date.now()}`);
  mkdirSync(trashDir, { recursive: true });
  for (const change of plan) {
    const text = readFileSync(change.path, "utf8");
    copyFileSync(change.path, join(trashDir, change.file)); // 원본 백업 — 가역 보장
    const updated = text.replace(/^( {2}project:\s*)(.+)$/m, (_, prefix) => `${prefix}${change.canonical}`);
    writeFileSync(change.path, updated, "utf8");
  }
  return trashDir;
}

const plan = planChanges();
if (!plan.length) {
  process.stdout.write("변경할 노트 없음 — 모든 scope가 이미 canonical.\n");
  process.exit(0);
}

process.stdout.write(`계획된 변경: ${plan.length}건\n`);
for (const c of plan) process.stdout.write(`  ${c.file}: ${c.current} -> ${c.canonical}\n`);

if (!APPLY) {
  process.stdout.write("\ndry-run 모드 — 실제 변경 없음. 적용하려면 --apply 플래그를 사용.\n");
} else {
  const trashDir = applyChanges(plan);
  process.stdout.write(`\n${plan.length}건 적용 완료. 백업 위치: ${trashDir}\n`);
}
