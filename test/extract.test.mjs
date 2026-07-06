import { test } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { extractNotes, ExtractError, isGrounded, tryBackends, parseJson, PROMPT, extractViaClaude, extractViaCodex, extractViaOllama } from "../lib/extract.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

// 기존 테스트(ollama mock)가 claude/codex CLI를 실제 호출하지 않도록 ollama만 사용.
// 신규 tryBackends 테스트는 목 함수를 직접 주입하므로 이 설정과 무관.
process.env.EXTRACT_BACKENDS = "ollama";

const mock = (content) => async () => ({ ok: true, json: async () => ({ message: { content } }) });

// ── isGrounded 테스트 ──────────────────────────────────────────

test("isGrounded: 발명 gist → false", () => {
  // gist에 "비용대비효과 낮음"이라는 표현이 verbatim에 없음 → F2 발명
  const gist = "프록시는 비용대비효과 낮음";
  const verbatim = "프록시 대신 저속+쿨다운 해도 되나?";
  assert.equal(isGrounded(gist, verbatim), false);
});

test("isGrounded: verbatim 발췌 gist → true", () => {
  // gist가 verbatim 토큰을 그대로 사용
  const gist = "헥토로 가자";
  const verbatim = "헥토로 가자 결제는 헥토로 결정";
  assert.equal(isGrounded(gist, verbatim), true);
});

test("isGrounded: 빈 gist → false", () => {
  assert.equal(isGrounded("", "어떤 verbatim"), false);
});

test("isGrounded: 단정화된 gist → false (질문을 사실로 재작성)", () => {
  // "써야 됨?" → "반드시 써야 한다" 로 재작성된 경우
  const gist = "드리즐 반드시 사용해야 한다";
  const verbatim = "굳이 드리즐 써야 됨?";
  assert.equal(isGrounded(gist, verbatim), false);
});

// ── 회귀: 교착어(조사·어미 변형) substring 매칭 ──
test("isGrounded: 조사 제거 발췌 → true (프록시 ⊂ 프록시는)", () => {
  assert.equal(isGrounded("프록시 좋다", "프록시는 좋다"), true);
});

test("isGrounded: 어미 변형 발췌 → true (이전 ⊂ 이전한다)", () => {
  assert.equal(isGrounded("헥토 이전", "헥토로 이전한다"), true);
});

// ── parseJson: codex envelope 추출 ───────────────────────────

test("parseJson: codex 헤더 envelope에서 JSON 추출", () => {
  const envelope = [
    "Reading prompt from stdin...",
    "OpenAI Codex v0.142.3",
    "--------",
    'user\n안녕\ncodex',
    '{"notes":[{"gist":"test","verbatim":"test 발화","modality":"committed","tags":[]}]}',
    "tokens used\n11,480",
  ].join("\n");
  const data = parseJson(envelope);
  assert.equal(data.notes[0].gist, "test");
});

test("parseJson: 코드펜스 JSON 추출", () => {
  const fenced = '```json\n{"notes":[]}\n```';
  const data = parseJson(fenced);
  assert.deepEqual(data.notes, []);
});

test("parseJson: raw JSON 그대로 파싱", () => {
  const raw = '{"notes":[]}';
  const data = parseJson(raw);
  assert.deepEqual(data.notes, []);
});

test("parseJson: 깨진 JSON → SyntaxError", () => {
  assert.throws(() => parseJson("이건 JSON 아님 {"), SyntaxError);
});

// ── tryBackends 체인 동작 ──────────────────────────────────────

test("tryBackends: 첫 백엔드 throw → 둘째 성공 반환", async () => {
  const failBackend = async () => { throw new Error("backend1 실패"); };
  const okBackend = async () => [{ gist: "성공", verbatim: "성공 발화", modality: "committed", tags: [] }];
  const result = await tryBackends("prompt", [failBackend, okBackend]);
  assert.equal(result[0].gist, "성공");
});

test("tryBackends: 첫 백엔드 성공 → 둘째 호출하지 않음", async () => {
  let secondCalled = false;
  const okBackend = async () => [{ gist: "첫째", verbatim: "첫째 발화", modality: "committed", tags: [] }];
  const secondBackend = async () => { secondCalled = true; return []; };
  await tryBackends("prompt", [okBackend, secondBackend]);
  assert.equal(secondCalled, false, "둘째 백엔드 호출 안 됨");
});

test("tryBackends: 전부 throw → ExtractError", async () => {
  const fail1 = async () => { throw new Error("1 실패"); };
  const fail2 = async () => { throw new Error("2 실패"); };
  const fail3 = async () => { throw new Error("3 실패"); };
  await assert.rejects(() => tryBackends("prompt", [fail1, fail2, fail3]), ExtractError);
});

test("tryBackends: 중간 백엔드 성공 → 해당 결과 반환", async () => {
  const fail = async () => { throw new Error("실패"); };
  const mid = async () => [{ gist: "중간성공", verbatim: "중간 발화", modality: "observed", tags: [] }];
  const result = await tryBackends("prompt", [fail, mid]);
  assert.equal(result[0].gist, "중간성공");
});

test("tryBackends: 동기 백엔드도 처리(await 호환)", async () => {
  const syncBackend = () => [{ gist: "동기", verbatim: "동기 발화", modality: "committed", tags: [] }];
  const result = await tryBackends("prompt", [syncBackend]);
  assert.equal(result[0].gist, "동기");
});

// ── extractNotes modality 반환 (기존 테스트 유지) ─────────────

test("노트 파싱", async () => {
  // gist 토큰("헥토", "결정")이 verbatim 토큰에 포함 → grounding 통과 → gist 그대로 반환
  global.fetch = mock(JSON.stringify({ notes: [{ gist: "헥토 결정", verbatim: "헥토 결정 완료", type: "decision", tags: ["pg"] }] }));
  const n = await extractNotes(["헥토 결정 완료"], []);
  assert.equal(n[0].gist, "헥토 결정");
});

test("정상 빈배열", async () => {
  global.fetch = mock(JSON.stringify({ notes: [] }));
  assert.deepEqual(await extractNotes(["x"], []), []);
});

test("깨진 JSON → ExtractError", async () => {
  global.fetch = mock("이건 JSON 아님 {");
  await assert.rejects(() => extractNotes(["x"], []), ExtractError);
});

test("호출 실패 → ExtractError", async () => {
  global.fetch = async () => { throw new Error("down"); };
  await assert.rejects(() => extractNotes(["x"], []), ExtractError);
});

test("extractNotes: modality 포함 반환 (LLM이 제공 시)", async () => {
  global.fetch = mock(JSON.stringify({ notes: [{ gist: "헥토로", verbatim: "헥토로 가자", modality: "committed", tags: [] }] }));
  const n = await extractNotes(["헥토로 가자"], []);
  assert.equal(n[0].modality, "committed");
});

test("extractNotes: modality 누락 시 기본값 committed", async () => {
  global.fetch = mock(JSON.stringify({ notes: [{ gist: "헥토로", verbatim: "헥토로 가자", tags: [] }] }));
  const n = await extractNotes(["헥토로 가자"], []);
  assert.equal(n[0].modality, "committed");
});

test("extractNotes: isGrounded 위반 시 gist → verbatim 첫 문장 폴백(drop 아님)", async () => {
  // gist에 verbatim에 없는 발명 토큰 포함 → 폴백
  global.fetch = mock(JSON.stringify({
    notes: [{ gist: "프록시는 성능저하 유발", verbatim: "프록시 대신 저속+쿨다운 해도 되나?", modality: "exploring", tags: [] }]
  }));
  const n = await extractNotes(["프록시 대신 저속+쿨다운 해도 되나?"], []);
  // 폴백 → gist가 verbatim에서 추출됨 (drop되지 않음)
  assert.equal(n.length, 1, "drop 아닌 폴백");
  // 폴백 gist는 verbatim 기반이어야 함
  assert.ok(isGrounded(n[0].gist, n[0].verbatim), "폴백 후 grounded 통과");
});

// ── C. durability 필드 — 일회성 자동 drop ────────────────────

test("extractNotes: durability=low → drop (일회성 자동 제거)", async () => {
  // VAULT_DOWNY_DURABILITY_DROP 기본 on. durability=low면 drop
  process.env.VAULT_DOWNY_DURABILITY_DROP = "1";
  global.fetch = mock(JSON.stringify({
    notes: [
      { gist: "구글번역 말고", verbatim: "구글번역 말고 직접 해줘", modality: "committed", durability: "low", tags: [] },
      { gist: "앞으로 이 템플릿 사용", verbatim: "앞으로 보고서는 이 템플릿으로", modality: "committed", durability: "high", tags: [] },
    ]
  }));
  const n = await extractNotes(["구글번역 말고 직접 해줘", "앞으로 보고서는 이 템플릿으로"], []);
  assert.equal(n.length, 1, "durability=low 1건 drop, high 1건 유지");
  assert.equal(n[0].gist, "앞으로 이 템플릿 사용", "high만 남음");
});

test("extractNotes: durability=high → keep", async () => {
  process.env.VAULT_DOWNY_DURABILITY_DROP = "1";
  global.fetch = mock(JSON.stringify({
    notes: [{ gist: "항상 이 방식 사용", verbatim: "앞으로 항상 TDD로 개발", modality: "committed", durability: "high", tags: [] }]
  }));
  const n = await extractNotes(["앞으로 항상 TDD로 개발"], []);
  assert.equal(n.length, 1, "durability=high는 keep");
});

test("extractNotes: durability 누락 → keep (과삭제 방지)", async () => {
  process.env.VAULT_DOWNY_DURABILITY_DROP = "1";
  global.fetch = mock(JSON.stringify({
    notes: [{ gist: "결제는 헥토로", verbatim: "결제는 헥토로 가자", modality: "committed", tags: [] }]
    // durability 필드 없음
  }));
  const n = await extractNotes(["결제는 헥토로 가자"], []);
  assert.equal(n.length, 1, "durability 누락 → 기본 keep");
});

test("extractNotes: DURABILITY_DROP=0 → low도 keep (토글 off)", async () => {
  process.env.VAULT_DOWNY_DURABILITY_DROP = "0";
  global.fetch = mock(JSON.stringify({
    notes: [{ gist: "구글번역 말고", verbatim: "구글번역 말고 직접 해줘", modality: "committed", durability: "low", tags: [] }]
  }));
  const n = await extractNotes(["구글번역 말고 직접 해줘"], []);
  assert.equal(n.length, 1, "DURABILITY_DROP=0이면 low도 keep");
  // 테스트 후 원상복구
  delete process.env.VAULT_DOWNY_DURABILITY_DROP;
});

// ── durability는 drop 판정용 신호일 뿐 저장 필드가 아님 ────────
// (origin/type 축 제거 이후 type도 죽은 값이라 함께 미출력)

test("extractNotes: 저장 노트 객체에 durability 키 없음 (drop 판정에만 쓰고 미저장)", async () => {
  process.env.VAULT_DOWNY_DURABILITY_DROP = "1";
  global.fetch = mock(JSON.stringify({
    notes: [{ gist: "앞으로 이 템플릿 사용", verbatim: "앞으로 보고서는 이 템플릿으로", modality: "committed", durability: "high", tags: [] }]
  }));
  const n = await extractNotes(["앞으로 보고서는 이 템플릿으로"], []);
  assert.equal(n.length, 1);
  assert.ok(!("durability" in n[0]), "durability는 저장 노트에 없어야 함");
});

test("extractNotes: 저장 노트 객체에 type 키 없음 (origin/type 축 제거로 죽은 값)", async () => {
  global.fetch = mock(JSON.stringify({
    notes: [{ gist: "헥토 결정", verbatim: "헥토 결정 완료", type: "decision", tags: ["pg"] }]
  }));
  const n = await extractNotes(["헥토 결정 완료"], []);
  assert.equal(n.length, 1);
  assert.ok(!("type" in n[0]), "type은 저장 노트에 없어야 함 (consolidate가 더 이상 사용 안 함)");
});

test("PROMPT 문자열에 durability 필드 포함", () => {
  // PROMPT 함수 export 후 내용 검증
  const promptText = PROMPT("테스트 발화", "기존 메모리");
  assert.ok(promptText.includes("durability"), "PROMPT에 durability 필드 설명 있어야 함");
  assert.ok(
    promptText.includes("high") && promptText.includes("low"),
    "PROMPT에 high/low 옵션 명시"
  );
});

// ── 외부 CLI 전송분만 redactForExternal 적용(ollama 미적용) ──────

test("extractViaClaude: 전송 프롬프트에 redactForExternal 적용(이메일 가림)", () => {
  const prompt = "발화: 연락처는 test@example.com 입니다";
  let sentPrompt;
  const mockRunner = (cmd, args, input) => { sentPrompt = input; return '{"notes":[]}'; };
  extractViaClaude(prompt, mockRunner);
  assert.ok(!sentPrompt.includes("test@example.com"), "이메일 원문이 그대로 나가면 안 됨");
  assert.ok(sentPrompt.includes("[EMAIL]"), "redact 라벨로 치환돼야 함");
});

test("extractViaCodex: 전송 프롬프트에 redactForExternal 적용(계좌형 숫자 가림)", () => {
  const prompt = "발화: 입금 계좌 123-456-789012";
  let sentPrompt;
  const mockRunner = (cmd, args, input) => { sentPrompt = input; return '{"notes":[]}'; };
  extractViaCodex(prompt, mockRunner);
  assert.ok(sentPrompt.includes("[ACCOUNT]"), "계좌형 숫자는 redactForExternal에서만 가려짐");
});

test("extractViaOllama: 로컬 경로라 redact 미적용(원문 유지)", async () => {
  const prompt = "발화: 연락처는 test@example.com 입니다";
  let sentBody;
  global.fetch = async (url, opts) => { sentBody = opts.body; return { ok: true, json: async () => ({ message: { content: '{"notes":[]}' } }) }; };
  await extractViaOllama(prompt);
  const parsed = JSON.parse(sentBody);
  assert.ok(parsed.messages[0].content.includes("test@example.com"), "ollama는 로컬이라 원문 그대로 보내야 함");
});

// ── 재귀 가드: 4개 훅에 가드 코드 존재 확인 ──────────────────

test("재귀 가드: 4개 훅 모두 VAULT_DOWNY_EXTRACTING 체크 존재", () => {
  const hooks = [
    "hooks/inject.mjs",
    "hooks/capture.mjs",
    "hooks/consolidate.mjs",
    "hooks/session-start.mjs",
  ];
  const basedir = join(__dirname, "..");
  for (const hook of hooks) {
    const src = readFileSync(join(basedir, hook), "utf8");
    assert.ok(
      src.includes("VAULT_DOWNY_EXTRACTING"),
      `${hook}에 재귀 가드 없음`
    );
  }
});
