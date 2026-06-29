import { execFileSync } from "node:child_process";
import { OLLAMA_URL, EXTRACT_MODEL, CLAUDE_CLI, CODEX_CLI, extractBackendNames } from "./config.mjs";

export class ExtractError extends Error {}

// ── 결정론 grounding 검증 ──────────────────────────────────────
// gist 토큰화: 공백 분리 후 구두점 제거, 2자 이상만.
function tok(s) {
  return String(s || "")
    .split(/\s+/)
    .map((t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter((t) => t.length >= 2);
}
// verbatim을 공백·구두점 제거한 단일 문자열로 — substring 매칭용.
function normStr(s) {
  return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * gist 토큰의 65% 이상이 verbatim에 substring으로 존재하는지 검사.
 * 교착어(조사·어미 변형) 대응: 토큰 정확매칭이 아니라 verbatim 문자열 포함 여부
 * ("프록시"⊂"프록시는", "이전"⊂"이전한다"). 위반 = 모델이 verbatim에 없는
 * 단어를 발명/재작성 → 신뢰 불가.
 * @param {string} gist
 * @param {string} verbatim
 * @returns {boolean}
 */
export function isGrounded(gist, verbatim) {
  const gt = tok(gist);
  if (!gt.length) return false;
  const v = normStr(verbatim);
  const inV = gt.filter((t) => v.includes(t)).length;
  return inV / gt.length >= 0.65;
}

// verbatim에서 첫 핵심 문장(첫 . / ? / ! 절단 또는 120자)을 추출 — 폴백용
function firstSentence(verbatim) {
  const s = String(verbatim || "").trim();
  const m = s.match(/^.{1,120}?[.?!？。]/);
  return m ? m[0].trim() : s.slice(0, 120).trim();
}

// ── 추출형 PROMPT (gist = verbatim 발췌, 재작성 금지) ──────────
const PROMPT = (cands, existing) =>
`다음은 한 작업 세션에서 사용자가 한 발화 모음이다. 미래 재사용 가치 있는 메모리만 추출하라.

규칙:
- gist는 발화에서 핵심 부분을 "그대로 복사"하라. 새 단어·근거·결론을 만들지 마라. 불필요한 말만 지워라.
- 발화가 질문/검토요청/탐색이면 gist도 질문 형태 그대로 둬라. 단정문으로 바꾸지 마라.
- modality: 사용자가 확정했으면 committed, 묻거나 검토 요청이면 exploring, 사실 관찰이면 observed.
- 가치 없으면(잡담·일회성 작업지시·일반상식) 제외. 빈 배열 허용.
- verbatim: 원문 발췌, 재작성 금지.
- 이미 있는 메모리 중복 제외: ${existing}

예시1 (질문→exploring):
발화: "굳이 드리즐 써야 됨? 프리즈마도 되지 않나?"
출력: {"notes":[{"gist":"굳이 드리즐 써야 됨?","verbatim":"굳이 드리즐 써야 됨? 프리즈마도 되지 않나?","modality":"exploring","tags":["orm","drizzle"]}]}

예시2 (확정→committed):
발화: "결제는 헥토로 가자. 다른 PG는 검토 안 함."
출력: {"notes":[{"gist":"결제는 헥토로 가자","verbatim":"결제는 헥토로 가자. 다른 PG는 검토 안 함.","modality":"committed","tags":["pg","payment"]}]}

반드시 JSON만: {"notes":[{"gist":"","verbatim":"","modality":"committed|exploring|observed","tags":[]}]}

발화:
${cands}`;

// parseJson: 코드펜스 또는 raw 텍스트에서 JSON 객체 추출.
// codex 같은 헤더 envelope("헤더\n{json}\n꼬리")도 처리한다.
export function parseJson(s) {
  let t = s.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) t = fence[1];
  else { const b = t.match(/\{[\s\S]*\}/); if (b) t = b[0]; }
  return JSON.parse(t);
}

// ── CLI 실행 헬퍼 ──────────────────────────────────────────────
// VAULT_DOWNY_EXTRACTING=1 환경변수 주입으로 자식 CLI 세션 훅 재귀 방지.
// 타임아웃은 VAULT_DOWNY_CLI_TIMEOUT_MS로 조절(backfill 대용량 세션은 더 길게).
function runCli(cmd, args, input) {
  const timeout = Number(process.env.VAULT_DOWNY_CLI_TIMEOUT_MS) || 60000;
  return execFileSync(cmd, args, {
    input,
    encoding: "utf8",
    timeout,
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, VAULT_DOWNY_EXTRACTING: "1" },
  });
}

// ── 백엔드별 추출 함수 ─────────────────────────────────────────

// claude -p : stdin으로 프롬프트 전달 → JSON 텍스트 직접 반환
export function extractViaClaude(prompt) {
  const out = runCli(CLAUDE_CLI, ["-p"], prompt);
  const data = parseJson(out);
  return data.notes || [];
}

// codex exec: stdin 읽음, 헤더 envelope + JSON 출력 → parseJson으로 추출.
// -s read-only: 사용자 글로벌 codex가 danger-full-access/approval=never라
// 순수 텍스트 추출에 불필요한 쓰기·실행 권한 차단(프롬프트 주입 방어).
export function extractViaCodex(prompt) {
  const out = runCli(CODEX_CLI, ["exec", "-s", "read-only", "--skip-git-repo-check"], prompt);
  const data = parseJson(out);
  return data.notes || [];
}

// ollama: fetch 기반. AbortSignal로 60s 타임아웃(행 방지 — runCli와 동일 예산)
export async function extractViaOllama(prompt) {
  const r = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: EXTRACT_MODEL,
      messages: [{ role: "user", content: prompt }],
      stream: false,
      format: "json",
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const content = (await r.json()).message.content;
  const data = parseJson(content);
  return data.notes || [];
}

// 백엔드 이름 → 함수 맵
const BACKEND_MAP = {
  claude: extractViaClaude,
  codex: extractViaCodex,
  ollama: extractViaOllama,
};

// ── 백엔드 체인: 첫 성공 반환, 전부 실패 → ExtractError ──────
// backends는 (prompt: string) => Promise<RawNote[]> | RawNote[] 형태의 함수 배열.
// 테스트 시 목 함수 배열을 직접 주입 가능.
export async function tryBackends(prompt, backends) {
  let lastErr;
  for (const fn of backends) {
    try {
      return await fn(prompt);
    } catch (e) {
      lastErr = e;
    }
  }
  throw new ExtractError(String(lastErr));
}

// ── isGrounded/firstSentence 적용 후 최종 노트 배열 반환 ────────
function applyGrounding(rawNotes) {
  return rawNotes
    .filter((n) => n && n.gist)
    .map((n) => {
      const gist = String(n.gist).trim();
      const verbatim = String(n.verbatim || "").trim();
      const modality = n.modality || "committed";

      // ⊆ 검증: gist 토큰이 verbatim에 충분히 포함되는지 확인(F2 발명 차단).
      // 위반 시 drop 아닌 폴백 — gist를 verbatim 첫 핵심 문장으로 대체.
      const groundedGist = isGrounded(gist, verbatim) ? gist : firstSentence(verbatim);

      return {
        gist: groundedGist,
        verbatim,
        modality,
        type: n.type || "fact",
        tags: (n.tags || []).map(String),
      };
    })
    .filter((n) => n.verbatim); // verbatim 비면 skip
}

export async function extractNotes(candTexts, existingGists) {
  const cands = candTexts.join("\n---\n").slice(0, 12000);
  const existing = existingGists.slice(0, 40).join("; ").slice(0, 3000);
  const prompt = PROMPT(cands, existing);

  const backendNames = extractBackendNames();
  const backends = backendNames.map((n) => BACKEND_MAP[n]).filter(Boolean);

  let rawNotes;
  try {
    rawNotes = await tryBackends(prompt, backends);
  } catch (e) {
    if (e instanceof ExtractError) throw e;
    throw new ExtractError(String(e));
  }

  return applyGrounding(rawNotes);
}
