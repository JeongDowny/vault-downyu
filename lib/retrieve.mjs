import { TOP_K, INJECT_BUDGET, MODALITY_WEIGHT, GATE_MIN_SAMPLE, GATE_K_SIGMA, MMR_LAMBDA } from "./config.mjs";
import { cosineTopK, prepareRow } from "./index.mjs";
import { resolveProject } from "./projects.mjs";

// HEADER: 탐색 중이던 질문을 확정 사실로 오해하지 않도록 톤 완화 (echo 루프 출구 차단)
const HEADER =
  "## 관련 과거 맥락 (자동 인출)\n" +
  "아래는 사용자의 과거 발화에서 뽑은 맥락이다. 일부는 확정 결정이 아니라 그때의 질문·고민일 수 있다. " +
  "현재 작업과 맞지 않으면 무시해도 되고, 단정적 사실로 취급하지 마라.\n";

const LABEL = { committed: "과거 결정", observed: "과거 관찰", exploring: "과거 고민/질문함" };

const approxTokens = (s) => Math.max(1, Math.floor(s.length / 3));

export function buildQuery(prompt, prevTurns = []) {
  return [...prevTurns, prompt].join("\n").trim();
}

// T10: 순수 지시어(명령)만 있는 짧은 프롬프트는 과거 맥락이 도움되지 않는다(참조가 없어
// 인출해도 무관한 노트만 섞임) → 인출 자체를 스킵한다. "이거 왜?"류 지시대명사 참조 질문은
// 직전 assistant 발화로 맥락을 보강해 인출하므로(inject.mjs) 여기 대상이 아니다 — 명령형
// 어미로 끝나는 짧은 문장/단독 응대사만 매칭한다.
const IMPERATIVE_ONLY =
  /^(?:ㄱㄱ|ㅇㅇ|응|넵|네|오케이|ok|좋아|고고|가자|계속해?|진행해?|시작해?|(?:실행|빌드|테스트|커밋|푸시|확인|저장)해?줘?)[.!~]*$/i;
const SHORT_SKIP_MIN = 4;

export function shouldSkipRetrieval(prompt) {
  const t = (prompt || "").trim();
  if (!t) return true;
  if (t.length < SHORT_SKIP_MIN) return true;
  return IMPERATIVE_ONLY.test(t);
}

// T10 적응 게이트: 존재 게이트(top1이 0 이하면 무매치) + 통계 컷(표본 충분할 때만 mean+kσ 아웃라이어만 통과).
// 결함#2 수정: mean/σ는 양수 후보만으로 계산한다. mean-centering 이후 분포는 0 중심이라
// 강한 음수 아웃라이어 하나가 섞이면(소규모 볼트 초기에 흔함) 전체로 계산한 mean/σ가
// 왜곡돼(음수가 σ를 부풀리고 mean을 낮춰) threshold가 관련 top1보다 커져 전부 컷되는
// 문제가 있었다 — 음수는 "배경"으로 보고 통계에서 제외하되, 최종 필터는 원본 pairs
// 전체에 적용한다(음수는 threshold(항상 양수 후보 평균 이상)에 자연히 걸러진다).
function gateEligible(pairs) {
  if (!pairs.length || pairs[0].score <= 0) return [];
  const positive = pairs.filter((p) => p.score > 0);
  if (positive.length < GATE_MIN_SAMPLE) return pairs;
  const scores = positive.map((p) => p.score);
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const variance = scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length;
  const std = Math.sqrt(variance);
  const threshold = mean + GATE_K_SIGMA * std;
  return pairs.filter((p) => p.score >= threshold);
}

// T12 표준 MMR: 매 라운드 argmax[λ·sim(q,d) − (1−λ)·max sim(d,selected)]로 1개씩 선택.
// sim(q,d)는 modality 가중까지 반영된 weighted score(cand.score) — committed가 exploring보다
// 다양성 트레이드오프에서도 우선되도록. redundancy 항(vecOf로 계산하는 문서-문서 유사도)은
// 반드시 relevance 항(cand.score, mu-centered 공간에서 나온 rawScore 기반)과 같은
// mu-centered 공간에서 비교해야 한다 — 결함#1: raw(비센터링) 공간은 anisotropy로
// 코사인이 전반적으로 포화(~0.99)돼 근접중복과 실제로 다른 주제를 구분하지 못한다.
function mmrSelect(pool, vecOf, dot, k, lambda) {
  const remaining = [...pool];
  const selected = [];
  while (selected.length < k && remaining.length) {
    let bestIdx = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const maxSim = selected.length
        ? Math.max(...selected.map((s) => dot(vecOf(s._i), vecOf(cand._i))))
        : 0;
      const mmrScore = lambda * cand.score - (1 - lambda) * maxSim;
      if (mmrScore > bestVal) { bestVal = mmrScore; bestIdx = i; }
    }
    selected.push(remaining[bestIdx]);
    remaining.splice(bestIdx, 1);
  }
  return selected;
}

/**
 * @param {number[]} queryVec
 * @param {object} idx - loadIndex() 결과
 * @param {string|null} project - resolveProject로 이미 정규화된 현재 project(T7). null이면 전역.
 * @param {number} [k]
 * @param {{registry?: object, aliasIndex?: Map}} [opts] - 노트 scope.project 정규화용(T7).
 *   미지정 시 노트 scope.project를 원본 라벨 그대로 비교한다.
 * @returns {{results: object[], raw_top30: {id:string, raw:number}[], candidates: {id:string, raw:number, weighted:number}[], empty: boolean}}
 */
export function rank(queryVec, idx, project, k = TOP_K, opts = {}) {
  const { registry, aliasIndex } = opts;
  const canonicalOf = (label) => {
    if (!label) return null;
    return registry && aliasIndex ? resolveProject(label, { registry, aliasIndex }) : label;
  };

  // T9: floor/게이트 이전 top-30 raw 분포 통째 기록(캘리브레이션용)
  const pairs = cosineTopK(queryVec, idx, 30);
  const raw_top30 = pairs.map(({ i, score }) => ({ id: idx.meta[i].id, raw: score }));

  const gated = gateEligible(pairs);
  const today = new Date().toISOString().slice(0, 10);

  const scored = gated
    .filter(({ i }) => {
      const m = idx.meta[i];
      if (m.superseded_by) return false; // T13: 대체된 노트는 말단 인출 후보에서 제외
      if (m.valid_until && String(m.valid_until).slice(0, 10) < today) return false;
      return true;
    })
    .map(({ i, score: rawScore }) => {
      const m = { ...idx.meta[i] };
      m._i = i; // MMR 중복 검사용 행 인덱스(반환 전 제거)
      m.rawScore = rawScore; // 표시·로깅용 원본 코사인 점수
      m.score = rawScore * (MODALITY_WEIGHT[m.modality] ?? 1.0); // T4: origin 가중 제거, modality만 남김
      return m;
    });

  // weighted score 내림차순, 동점이면 최신 생성순
  scored.sort((a, b) => b.score - a.score || String(b.created).localeCompare(String(a.created)));

  // T7 하드필터: 현재 project 지정 시 동일 project 노트 풀 우선. 풀이 k 미만이면 전역 폴백.
  const projectPool = project ? scored.filter((m) => canonicalOf((m.scope || {}).project) === project) : scored;
  const pool = project && projectPool.length < k ? scored : projectPool;

  const { dim, rows, mu } = idx;
  const vecOf = (i) => prepareRow(rows, i, dim, mu); // mu-centered — relevance 항과 동일 공간(결함#1)
  const dot = (a, b) => { let s = 0; for (let t = 0; t < a.length; t++) s += a[t] * b[t]; return s; };

  const selected = mmrSelect(pool, vecOf, dot, k, MMR_LAMBDA);
  const results = selected.map(({ _i, ...rest }) => rest);
  const candidates = scored.map(({ id, rawScore, score }) => ({ id, raw: rawScore, weighted: score }));

  return { results, raw_top30, candidates, empty: results.length === 0 };
}

export function formatInjection(results) {
  if (!results.length) return "";
  const lines = [HEADER];
  let budget = INJECT_BUDGET - approxTokens(HEADER);
  for (const m of results) {
    // modality 기반 라벨, 없으면 "참고"
    const label = LABEL[m.modality] || "참고";
    const vb = (m.verbatim || "").replace(/\s+/g, " ").slice(0, 120);
    // 표시 점수는 rawScore(원본 코사인) 사용 — 가중 후 score 아님
    const displayScore = (m.rawScore ?? m.score ?? 0).toFixed(2);
    const line = `- [${label}·${m.created || ""}·${displayScore}] ${m.gist || ""}`;
    const verbatimLine = vb ? `\n    ↳ "${vb}"` : "";
    const t = approxTokens(line + verbatimLine);
    if (t > budget) break;
    budget -= t;
    lines.push(line + verbatimLine);
  }
  return lines.length === 1 ? "" : lines.join("\n");
}
