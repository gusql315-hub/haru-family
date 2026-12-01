// 항목 아이콘. 모두 24×24 격자, 같은 굵기의 선(stroke)으로 그린 자체 제작 아이콘입니다.
// 색은 currentColor를 따르므로, 쓰는 곳에서 구성원 색을 color로 지정합니다.

export const ICONS = {
  bible: { label: '성경', d: 'M6.5 3H18a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6.5A2.5 2.5 0 0 1 4 18.5v-13A2.5 2.5 0 0 1 6.5 3ZM4 18.5A2.5 2.5 0 0 1 6.5 16H19M11.5 6.5v6M9 8.8h5' },
  dumbbell: { label: '운동', d: 'M6.5 6.5v11M3.5 9v6M17.5 6.5v11M20.5 9v6M6.5 12h11' },
  walk: { label: '걷기', d: 'M13.5 5.5a1.5 1.5 0 1 0 0-.01M10 21l2.2-5.2 2.8 2.4V21M12.2 15.8 13.6 9.5 10 11l-1.6 3M13.6 9.5l2.4 3.2 3 .6' },
  book: { label: '독서', d: 'M3 5.5c3-1.2 6-1 9 1 3-2 6-2.2 9-1v13c-3-1.2-6-1-9 1-3-2-6-2.2-9-1v-13ZM12 6.5v13' },
  water: { label: '물', d: 'M12 3.5c3.2 4 6 7.3 6 10.8a6 6 0 0 1-12 0c0-3.5 2.8-6.8 6-10.8ZM9 14.5a3 3 0 0 0 3 3' },
  pencil: { label: '일기', d: 'M15 4.5 19.5 9 9 19.5H4.5V15L15 4.5ZM12.8 6.7l4.5 4.5' },
  heart: { label: '감사·기도', d: 'M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20Z' },
  pill: { label: '영양제', d: 'M10.6 4.6a4.9 4.9 0 0 1 6.9 6.9l-6 6a4.9 4.9 0 0 1-6.9-6.9l6-6ZM8.5 8.5l7 7' },
  moon: { label: '수면', d: 'M19.5 14.5A7.8 7.8 0 1 1 9.5 4.5a6.2 6.2 0 0 0 10 10Z' },
  sun: { label: '아침', d: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.5 5.5l1.4 1.4M17.1 17.1l1.4 1.4M5.5 18.5l1.4-1.4M17.1 6.9l1.4-1.4' },
  apple: { label: '식단', d: 'M12 7.5c-2-1.5-7-1.2-7 4.8 0 4 2.8 8.2 5 8.2 1 0 1.4-.5 2-.5s1 .5 2 .5c2.2 0 5-4.2 5-8.2 0-6-5-6.3-7-4.8ZM12 7.5c0-2 1-3.5 3-4.3' },
  check: { label: '기타', d: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 12.3l2.8 2.8L16 9.8' },
};

export const ICON_KEYS = Object.keys(ICONS);
const DEFAULT_BY_KIND = { bible: 'bible', exercise: 'dumbbell', check: 'check' };

export const iconKeyOf = (habit) => (habit?.icon && ICONS[habit.icon] ? habit.icon : DEFAULT_BY_KIND[habit?.kind] || 'check');

// 항목 이름으로 어울리는 아이콘 추천 (사용자가 직접 고르기 전까지만 사용)
const HINTS = [
  [/물|water/i, 'water'], [/독서|책|읽기/, 'book'], [/성경|말씀|큐티|QT/i, 'bible'],
  [/운동|헬스|근력|스쿼트|플랭크|요가/, 'dumbbell'], [/걷|산책|달리|러닝|조깅|만보/, 'walk'],
  [/일기|기록|글쓰기|필사/, 'pencil'], [/감사|기도|묵상|칭찬/, 'heart'], [/약|영양제|비타민/, 'pill'],
  [/잠|수면|일찍 자/, 'moon'], [/아침|기상|일찍 일어/, 'sun'], [/식단|채소|과일|밥|간식/, 'apple'],
];
export function suggestIcon(name) {
  const hit = HINTS.find(([re]) => re.test(name || ''));
  return hit ? hit[1] : null;
}

const NS = 'http://www.w3.org/2000/svg';
export function iconSvg(key, { cls = 'icon', label } = {}) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); } else svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', (ICONS[key] || ICONS.check).d);
  svg.append(p);
  return svg;
}
