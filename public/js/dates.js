// 날짜는 기기 현지 시간 기준 'YYYY-MM-DD' 문자열로 다룹니다.
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
export const WEEKDAY_SHORT = WEEKDAYS;

export const pad = (n) => String(n).padStart(2, '0');
export const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayISO = () => toISO(new Date());
export function parseISO(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export const isISODate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && toISO(parseISO(s)) === s;
export function addDays(s, n) {
  const d = parseISO(s);
  d.setDate(d.getDate() + n);
  return toISO(d);
}
export const monthOf = (s) => s.slice(0, 7);
export const isYM = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
export function monthRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return [`${ym}-01`, `${ym}-${pad(last)}`];
}
export function fmtLong(s) {
  const d = parseISO(s);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS[d.getDay()]}요일`;
}
export function fmtShort(s) {
  const d = parseISO(s);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
}
export function fmtMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${y}년 ${m}월`;
}
export function relativeLabel(s) {
  const t = todayISO();
  if (s === t) return '오늘';
  if (s === addDays(t, -1)) return '어제';
  if (s === addDays(t, 1)) return '내일';
  return null;
}
