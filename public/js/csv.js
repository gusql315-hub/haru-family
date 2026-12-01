// 성경 구절 CSV 가져오기
// 머리글: date,book,chapter,verse_start,verse_end,text,translation,source
import { isISODate } from './dates.js';
import { findBook } from './bible-books.js';

export function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export const CSV_HEADER = ['date', 'book', 'chapter', 'verse_start', 'verse_end', 'text', 'translation', 'source'];

// 반환: { rows: [유효한 행], errors: ['3행: …'] }
export function validateVerseRows(table) {
  const errors = [];
  const rows = [];
  if (!table.length) return { rows, errors: ['내용이 비어 있어요.'] };
  const header = table[0].map((c) => c.trim().toLowerCase());
  const missing = CSV_HEADER.filter((c) => c !== 'verse_end' && !header.includes(c));
  if (missing.length) return { rows, errors: [`첫 줄(머리글)에 ${missing.join(', ')} 열이 필요해요.`] };
  const col = (r, name) => (r[header.indexOf(name)] ?? '').trim();
  const seen = new Set();
  table.slice(1).forEach((r, i) => {
    const line = i + 2;
    const day = col(r, 'date');
    const book = findBook(col(r, 'book'));
    const chapter = Number(col(r, 'chapter'));
    const vs = Number(col(r, 'verse_start'));
    const veRaw = header.includes('verse_end') ? col(r, 'verse_end') : '';
    const ve = veRaw === '' ? null : Number(veRaw);
    const body = col(r, 'text');
    const translation = col(r, 'translation');
    const source = col(r, 'source');
    const problems = [];
    if (!isISODate(day)) problems.push('날짜 형식(YYYY-MM-DD)');
    if (!book) problems.push('책 이름');
    else if (!Number.isInteger(chapter) || chapter < 1 || chapter > book.chapters) problems.push('장 번호');
    if (!Number.isInteger(vs) || vs < 1 || vs > 176) problems.push('시작 절');
    if (ve !== null && (!Number.isInteger(ve) || ve < vs)) problems.push('끝 절');
    if (!body || body.length > 2000) problems.push('본문');
    if (!translation) problems.push('번역본');
    if (!source) problems.push('출처');
    if (seen.has(day)) problems.push('같은 날짜가 중복됨');
    if (problems.length) { errors.push(`${line}행: ${problems.join(', ')} 확인 필요`); return; }
    seen.add(day);
    rows.push({ day, book: book.name, chapter, verse_start: vs, verse_end: ve, body, translation, source });
  });
  return { rows, errors };
}
