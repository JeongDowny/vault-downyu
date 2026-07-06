// 결정론 질문 분류 — verbatim 종결어미 + 확정 키워드. LLM modality는 보조.
// 역할: modality 축은 발화가 "얼마나 확정이냐"(committed/exploring/observed)를 분류.

// 의문 지표: ?·？ 또는 한국어 의문 패턴. 단 거임/거야는 평서 확정("안쓸거임")에도
// 붙어 오분류 → 제외. 이런 종결이 진짜 질문이면 보통 ?가 붙으므로 손실 없음.
const QUESTION_PATTERN = /[?？]|는지|않나|됩니까|일까|할까|을까|ㄹ까|ㄴ가|되나/;

// 확정 키워드: 이 단어가 있으면 질문형이어도 committed로 처리.
// "이걸로"는 확정어 아닌 지시어("이것으로")라 "이걸로 갈까?" 같은 탐색질문을
// committed로 오분류시켜 제외(가자/하자/확정이 실제 확정 신호를 이미 커버).
const COMMITTED_KEYWORDS = /하기로|확정|가자|무조건|하자/;
// 확정의 부정 — "확정" substring이 "미확정"을 committed로 오인하는 것 방지
const NEG_COMMIT = /미확정|불확정/;

/**
 * verbatim 발화와 LLM 제안 modality를 받아 최종 modality를 결정론으로 판정.
 * 결정론(verbatim 분석) > LLM 보조 순. 질문 판정은 LLM observed보다 우선(설계 원칙).
 * @param {string} verbatim - 원문 발화
 * @param {string|undefined} llmModality - LLM이 제안한 modality(committed|exploring|observed)
 * @returns {"committed"|"exploring"|"observed"}
 */
export function classifyModality(verbatim, llmModality) {
  const v = (verbatim || "").trim();

  // 확정 키워드(부정형 아닐 때)가 있으면 질문형이어도 committed
  if (!NEG_COMMIT.test(v) && COMMITTED_KEYWORDS.test(v)) return "committed";

  // 결정론 의문 패턴이 LLM 판정보다 우선
  if (QUESTION_PATTERN.test(v)) return "exploring";

  // observed는 결정론으로 못 잡으므로 LLM 보조
  if (llmModality === "observed") return "observed";
  if (llmModality === "exploring") return "exploring";

  return "committed";
}
