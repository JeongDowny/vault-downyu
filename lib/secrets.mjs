const P = {
  openai: /sk-[A-Za-z0-9]{20,}/g,
  aws: /AKIA[0-9A-Z]{16}/g,
  github: /gh[pousr]_[A-Za-z0-9]{30,}/g,
  google: /AIza[0-9A-Za-z_\-]{30,}/g,
  slack: /xox[baprs]-[0-9A-Za-z\-]{10,}/g,
  jwt: /eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}/g,
  pem: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  dburl: /[a-z]+:\/\/[^:\s]+:[^@\s]+@[^/\s]+/g,
  bearer: /Bearer\s+[A-Za-z0-9._\-]{16,}/g,
  krrrn: /\b\d{6}-[1-4]\d{6}\b/g,
  email: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g,
  phone: /(?:\+?82[-\s]?|\b0)1[016789]-?\d{3,4}-?\d{4}\b/g,
};
// 패턴별 치환 라벨. 지정 없으면 기존 [REDACTED:name] 형식 유지.
const LABEL = {
  email: "[EMAIL]",
  phone: "[PHONE]",
};
export function scan(text) {
  return Object.entries(P).filter(([, re]) => { re.lastIndex = 0; return re.test(text); }).map(([n]) => n);
}
export function redact(text) {
  let out = text;
  for (const [n, re] of Object.entries(P)) out = out.replace(re, LABEL[n] || `[REDACTED:${n}]`);
  return out;
}

// 계좌형 숫자(00-000000-00 등)는 오탐이 커서 저장 redact엔 넣지 않고,
// 외부 CLI로 원문을 보내야 하는 경로에서만 이 함수를 통해 추가로 가린다.
const ACCOUNT_RE = /\b\d{2,3}-\d{2,6}-\d{2,6}\b/g;
export function redactForExternal(text) {
  // 기본 redact를 먼저 적용해 휴대폰 번호가 계좌로 오분류되지 않게 한다.
  return redact(text).replace(ACCOUNT_RE, "[ACCOUNT]");
}
