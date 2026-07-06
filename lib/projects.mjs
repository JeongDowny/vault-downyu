// canonical project registry + cwd/scope 리졸버.
//
// lib/yaml.mjs의 프론트매터 미니 파서는 (1) 키 정규식이 [A-Za-z0-9_]+ 로 제한돼
// "dnd-web"처럼 하이픈이 들어간 canonical key를 파싱하지 못하고, (2) 중첩도 1단(맵 하나)까지만
// 지원해 projects.yaml의 project -> {aliases,paths,subscopes} 2단 구조를 표현할 수 없다.
// 그래서 이 파일 전용의 최소 파서(parseProjectsYaml)를 별도로 둔다 — yaml.mjs는 수정하지 않는다.
import { existsSync, readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep, basename } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_PROJECTS_PATH = join(__dirname, "..", "projects.yaml");

// 사용자별 오버라이드 위치. os.homedir()은 POSIX에서 process.env.HOME을 우선 사용하므로
// 테스트는 HOME을 임시 디렉터리로 바꿔 이 경로를 격리할 수 있다.
const userProjectsPath = () => join(homedir(), ".claude", "vault-downy", "projects.yaml");
const pendingQueuePath = () => join(homedir(), ".claude", "vault-downy", "projects-pending.jsonl");

function parseInlineArray(raw) {
  if (!raw.startsWith("[")) return [];
  // 닫는 ']' 이후의 트레일링 주석(`[a,b] # 주석`)은 무시한다.
  const end = raw.lastIndexOf("]");
  if (end < 0) return [];
  const body = raw.slice(1, end).trim();
  if (!body) return [];
  return body.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * projects.yaml 전용 최소 파서.
 * 지원 형태:
 *   projects:
 *     <key>:          # 들여쓰기 2칸
 *       aliases: [a, b]   # 들여쓰기 4칸, 인라인 배열만 지원
 *       paths: []
 *       subscopes: []
 * 주석(#)과 빈 줄은 무시한다.
 */
function parseProjectsYaml(text) {
  const projects = {};
  let currentEntry = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, "");
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.match(/^ */)[0].length;
    const kv = trimmed.match(/^([^\s:][^:]*):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    const rest = kv[2].trim();
    if (indent === 0) continue; // 최상위 "projects:" — 값 없이 통과
    if (indent === 2) {
      currentEntry = { aliases: [], paths: [], subscopes: [] };
      projects[key] = currentEntry;
    } else if (indent >= 4 && currentEntry) {
      currentEntry[key] = parseInlineArray(rest);
    }
  }
  return { projects };
}

function stripNumberPrefix(s) {
  return s.replace(/^\d+_/, "");
}

// scope 라벨/alias 비교용 정규화: 앞뒤 공백 제거, 소문자화, 번호 프리픽스 제거.
export function normalizeLabel(s) {
  return stripNumberPrefix(String(s).trim().toLowerCase());
}

function mergeEntries(base, extra) {
  return {
    aliases: Array.from(new Set([...(base?.aliases ?? []), ...(extra?.aliases ?? [])])),
    paths: Array.from(new Set([...(base?.paths ?? []), ...(extra?.paths ?? [])])),
    subscopes: Array.from(new Set([...(base?.subscopes ?? []), ...(extra?.subscopes ?? [])])),
  };
}

function mergeRegistries(base, override) {
  const merged = {};
  for (const [key, entry] of Object.entries(base)) merged[key] = mergeEntries(entry, null);
  for (const [key, entry] of Object.entries(override)) {
    merged[key] = mergeEntries(merged[key], entry);
  }
  return merged;
}

/**
 * 레포 기본 projects.yaml과 사용자 오버라이드(~/.claude/vault-downy/projects.yaml)를
 * 병합해 레지스트리를 반환한다. 오버라이드는 aliases/paths/subscopes를 합집합으로 병합한다.
 */
export function loadRegistry() {
  const repoText = readFileSync(REPO_PROJECTS_PATH, "utf8");
  const repo = parseProjectsYaml(repoText).projects;

  const overridePath = userProjectsPath();
  if (!existsSync(overridePath)) return { projects: repo };

  const overrideText = readFileSync(overridePath, "utf8");
  const override = parseProjectsYaml(overrideText).projects;
  return { projects: mergeRegistries(repo, override) };
}

/**
 * alias(및 canonical key 자신) -> canonical key 역인덱스를 1회 구성한다.
 * 정규화(normalizeLabel) 후 저장하므로 조회 시에도 동일하게 정규화해서 찾아야 한다.
 */
export function buildAliasIndex(registry) {
  const index = new Map();
  for (const [key, entry] of Object.entries(registry.projects)) {
    index.set(normalizeLabel(key), key);
    for (const alias of entry.aliases ?? []) index.set(normalizeLabel(alias), key);
  }
  return index;
}

function recordPending(input) {
  const dir = dirname(pendingQueuePath());
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({ input, at: new Date().toISOString() }) + "\n";
  appendFileSync(pendingQueuePath(), line, "utf8");
}

/**
 * cwd 절대경로 또는 scope 라벨 문자열을 canonical project key로 정규화한다.
 *
 * - 절대경로: registry의 project.paths 하위인지 우선 매칭. 등록된 paths가 없거나
 *   불일치하면(현재 대다수 프로젝트가 paths: [] 상태) basename을 scope 라벨처럼 취급해
 *   alias 인덱스로 재시도한다 — paths가 채워지기 전까지도 즉시 쓸 수 있게 하기 위한 폴백.
 * - scope 라벨 문자열: alias 역인덱스로 canonical 정규화(번호 프리픽스 제거 포함).
 * - 미매칭: null. options.recordPending=true면 (기본 off) 추후 검토용 큐에 append.
 *
 * @param {string} input - cwd 절대경로 또는 scope 라벨
 * @param {object} [options]
 * @param {{projects: object}} [options.registry] - 미지정 시 loadRegistry() 호출
 * @param {Map<string,string>} [options.aliasIndex] - 미지정 시 registry로부터 구성
 * @param {boolean} [options.recordPending=false] - 미매칭 시 pending 큐에 기록할지
 * @returns {string|null} canonical project key 또는 null
 */
export function resolveProject(input, options = {}) {
  if (typeof input !== "string" || !input.trim()) return null;

  const registry = options.registry ?? loadRegistry();
  const aliasIndex = options.aliasIndex ?? buildAliasIndex(registry);
  const recordUnmatched = options.recordPending === true;

  const isAbsolutePath = input.startsWith("/") || input.startsWith(sep);
  if (isAbsolutePath) {
    const normalizedInput = resolve(input);
    for (const [key, entry] of Object.entries(registry.projects)) {
      for (const p of entry.paths ?? []) {
        if (!p) continue;
        const normalizedPath = resolve(p);
        if (normalizedInput === normalizedPath || normalizedInput.startsWith(normalizedPath + sep)) {
          return key;
        }
      }
    }
    const base = basename(normalizedInput.replace(/\/+$/, ""));
    const hit = aliasIndex.get(normalizeLabel(base));
    if (hit) return hit;
    if (recordUnmatched) recordPending(input);
    return null;
  }

  const hit = aliasIndex.get(normalizeLabel(input));
  if (hit) return hit;
  if (recordUnmatched) recordPending(input);
  return null;
}
