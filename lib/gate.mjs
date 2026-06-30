import { CHEAP_SCORE_MIN } from "./config.mjs";
export { CHEAP_SCORE_MIN };
const KW = /(결정|하기로|가자|이걸로|앞으로|무조건|선호|싫|좋아하|규칙|원칙|배웠|알고보니|결국|하지\s?마|하면\s?안|대신|방침|항상|never|always|말고|정정|바꾸자|기준)/;
const FP = /(나는|내가|우리는|난\s|제\s|저는)/;

/**
 * gate 통과 점수를 계산한다.
 *
 * 재설계 원칙 (recall 우선):
 *  - gate FN = 영구손실, gate FP = 싼에러(LLM이 버림)이므로 recall 우선.
 *  - 길이 기반 broad admit: 실질 길이 ≥40자면 KW 없어도 통과(score=2).
 *  - 짧은 발화(<40자)는 KW + FP 조합이 있어야 통과(score=2).
 *  - KW는 booster 역할만 — 단독으로 통과/탈락을 결정하지 않음.
 *    (기존: KW+2가 통과 유일 사유 → 스킬 본문 우연매칭 FP + KW없는 긴발화 FN 동시 발생)
 *
 * score 공식: (len>=40?2:0) + (KW?1:0) + (FP?1:0)
 * CHEAP_SCORE_MIN=2 유지.
 */
export function cheapScore(text) {
  const t = (text || "").trim();
  // recall 우선: 실질 길이(>=15자)면 통과 — 한국어 짧은 선호("디자인 미니멀하게")도 회수.
  // 짧아도 결정/1인칭 신호 있으면 통과. 매우 짧은 ack("ㅇㅇ","다시","ㄱㄱ")만 탈락.
  // 가치/일회성 판단은 claude extract + durability에 위임(gate는 비-content만 거름).
  if (t.length >= 15) return 2;
  if (KW.test(t) || FP.test(t)) return 2;
  return 0;
}
