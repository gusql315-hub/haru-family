// 구성원 색상. 흰 배경에서 구분되고, 체크 버튼의 흰 체크 표시가 잘 보이는 채도로 골랐습니다.
export const COLORS = [
  { hex: '#E0558A', name: '핑크' },
  { hex: '#8A5FD0', name: '보라' },
  { hex: '#2F74E0', name: '파랑' },
  { hex: '#1E9A66', name: '초록' },
  { hex: '#E07B1F', name: '주황' },
  { hex: '#138E95', name: '청록' },
  { hex: '#D63F44', name: '빨강' },
  { hex: '#8F6A3E', name: '갈색' },
];

export function colorName(hex) {
  const c = COLORS.find((x) => x.hex.toLowerCase() === String(hex).toLowerCase());
  return c ? c.name : hex;
}

export function firstFreeColor(usedHexes) {
  const used = new Set(usedHexes.map((x) => x.toLowerCase()));
  return (COLORS.find((c) => !used.has(c.hex.toLowerCase())) || COLORS[0]).hex;
}
