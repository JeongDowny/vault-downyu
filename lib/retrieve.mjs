import { basename } from "node:path";
import { TOP_K, INJECT_BUDGET, SCOPE_DEMOTE, ORIGIN_WEIGHT, MODALITY_WEIGHT, SCORE_FLOOR } from "./config.mjs";
import { cosineTopK } from "./index.mjs";

// HEADER: 탐색 중이던 질문을 확정 사실로 오해하지 않도록 톤 완화 (echo 루프 출구 차단)
const HEADER =
  "## 관련 과거 맥락 (자동 인출)\n" +
  "아래는 사용자의 과거 발화에서 뽑은 맥락이다. 일부는 확정 결정이 아니라 그때의 질문·고민일 수 있다. " +
  "현재 작업과 맞지 않으면 무시해도 되고, 단정적 사실로 취급하지 마라.\n";

// modality 기반 라벨 (origin 라벨에서 전환)
const LABEL = { committed: "과거 결정", observed: "과거 관찰", exploring: "과거 고민/질문함" };

const approxTokens = (s) => Math.max(1, Math.floor(s.length / 3));

export function buildQuery(prompt, prevTurns = []) {
  return [...prevTurns, prompt].join("\n").trim();
}

export function rank(queryVec, idx, cwd, k = TOP_K) {
  // 넓게 후보 수집 후 floor + 가중 정렬
  const pairs = cosineTopK(queryVec, idx, 30);
  // 최상위 raw score가 floor 미만이면 전부 비관련 → 빈 주입
  if (!pairs.length || pairs[0].score < SCORE_FLOOR) return [];
  const eligible = pairs.filter((p) => p.score >= SCORE_FLOOR);

  const proj = cwd ? basename(cwd.replace(/\/+$/, "")) : null;
  const today = new Date().toISOString().slice(0, 10);

  const scored = eligible
    .filter(({ i }) => {
      const m = idx.meta[i];
      if (m.superseded_by) return false;
      if (m.valid_until && String(m.valid_until).slice(0, 10) < today) return false;
      return true;
    })
    .map(({ i, score: rawScore }) => {
      const m = { ...idx.meta[i] };
      // rawScore: 표시·floor용 원본 코사인 점수
      m.rawScore = rawScore;
      // 1단계: scope 강등
      const np = (m.scope || {}).project;
      let ws = proj && np && np !== proj ? rawScore * SCOPE_DEMOTE : rawScore;
      // 2단계: modality 가중(없으면 origin 기반 폴백 — 구형 노트 하위호환)
      ws *= (MODALITY_WEIGHT[m.modality] ?? ORIGIN_WEIGHT[m.origin] ?? 1.0);
      // score: 랭킹용 가중 점수
      m.score = ws;
      return m;
    });

  // weighted score 내림차순, 동점이면 최신 생성순
  scored.sort((a, b) => b.score - a.score || String(b.created).localeCompare(String(a.created)));
  return scored.slice(0, k);
}

export function formatInjection(results) {
  if (!results.length) return "";
  const lines = [HEADER];
  let budget = INJECT_BUDGET - approxTokens(HEADER);
  for (const m of results) {
    // modality 기반 라벨, 없으면 origin 폴백, 그래도 없으면 "참고"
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
