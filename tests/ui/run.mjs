// 화면 흐름 테스트 (headless Chrome + Playwright).
// supabase-js 대신 tests/ui/mock-supabase.js 를 주입해 실제 앱 코드를 그대로 실행합니다.
//   PLAYWRIGHT_MODULE=/path/to/playwright  CHROME_PATH=/usr/bin/google-chrome  node tests/ui/run.mjs
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const PORT = 5199;
const BASE = `http://localhost:${PORT}/`;
const SHOTS = join(here, 'screens');
mkdirSync(SHOTS, { recursive: true });

const mock = readFileSync(join(here, 'mock-supabase.js'), 'utf8');
const fakeConfig = 'export const SUPABASE_URL = "https://mock.supabase.co"; export const SUPABASE_KEY = "test";';
const emptyConfig = 'export const SUPABASE_URL = ""; export const SUPABASE_KEY = "";';

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} - ${msg}`); if (!cond) failures++; };

const server = spawn(process.execPath, [join(root, 'scripts', 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 500));
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

async function newPage({ mobile = true, config = fakeConfig, seed = null, sw = 'block' } = {}) {
  const ctx = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 860 },
    deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile, locale: 'ko-KR', timezoneId: 'Asia/Seoul',
    serviceWorkers: sw,
  });
  // supabase-js는 메모리 백엔드로 바꾸고, 글꼴 CSS는 빈 파일로(테스트는 외부 네트워크 없이)
  await ctx.route('https://cdn.jsdelivr.net/**', (r) => (r.request().url().includes('supabase-js')
    ? r.fulfill({ contentType: 'text/javascript', body: mock })
    : r.fulfill({ contentType: 'text/css', body: '' })));
  await ctx.route('**/js/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: config }));
  if (seed) await ctx.addInitScript((s) => { window.__MOCK_SEED__ = s; }, seed);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return { ctx, page, errors };
}
const shot = async (page, name) => {
  const text = await page.evaluate(() => document.body.innerText);
  ok(!/\bnull\b|undefined/.test(text), `[${name}] 화면에 null/undefined 글자 없음`);
  return page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
};

// ── 날짜 도우미 (Asia/Seoul) ──
const seoulToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const [ty, tm] = seoulToday.split('-').map(Number);
const prev = new Date(ty, tm - 2, 1);
const prevYM = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
const daysInPrev = new Date(prev.getFullYear(), prev.getMonth() + 1, 0).getDate();

function seedFamily() {
  const t = new Date().toISOString();
  const u = { mom: 'u-mom', sis: 'u-sis', dad: 'u-dad' };
  const f = 'fam-1';
  const m = { mom: 'm-mom', sis: 'm-sis', dad: 'm-dad' };
  const h = { bible: 'h-bible', ex: 'h-ex', water: 'h-water' };
  const checks = [];
  const workouts = [];
  let s = 7;
  const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  const acts = ['걷기', '스트레칭', '자전거', '줄넘기'];
  for (let d = 1; d <= daysInPrev; d++) {
    const day = `${prevYM}-${String(d).padStart(2, '0')}`;
    for (const who of ['mom', 'sis', 'dad']) {
      if (rnd() < 0.75) checks.push({ id: `c${checks.length}`, family_id: f, habit_id: h.bible, member_id: m[who], day, note: null, created_at: t });
      if (rnd() < 0.4) checks.push({ id: `c${checks.length}`, family_id: f, habit_id: h.water, member_id: m[who], day, note: null, created_at: t });
      if (rnd() < 0.45) workouts.push({ id: `w${workouts.length}`, family_id: f, member_id: m[who], day, activity: acts[Math.floor(rnd() * 4)], duration_min: 20 + Math.floor(rnd() * 40), reps: null, note: null, created_at: t });
    }
  }
  checks.push({ id: 'c-today', family_id: f, habit_id: h.bible, member_id: m.sis, day: seoulToday, note: null, created_at: t });
  workouts.push({ id: 'w-today', family_id: f, member_id: m.sis, day: seoulToday, activity: '줄넘기', duration_min: 15, reps: 300, note: '저녁 먹고 아파트 앞에서', created_at: t });
  return {
    users: [{ id: u.mom, email: 'mom@example.com' }, { id: u.sis, email: 'sis@example.com' }, { id: u.dad, email: 'dad@example.com' }],
    session: { user: { id: u.mom, email: 'mom@example.com' } },
    families: [{ id: f, name: '우리집', invite_code: 'K7PM3XQA', created_by: u.mom, created_at: t }],
    members: [
      { id: m.mom, family_id: f, user_id: u.mom, display_name: '엄마', color: '#E0558A', role: 'owner', created_at: '2026-01-01T00:00:00Z' },
      { id: m.sis, family_id: f, user_id: u.sis, display_name: '동생', color: '#8A5FD0', role: 'member', created_at: '2026-01-02T00:00:00Z' },
      { id: m.dad, family_id: f, user_id: u.dad, display_name: '아빠', color: '#2F74E0', role: 'member', created_at: '2026-01-03T00:00:00Z' },
    ],
    habits: [
      { id: h.bible, family_id: f, name: '성경 읽기', kind: 'bible', sort_order: 1, icon: 'bible', created_at: t },
      { id: h.ex, family_id: f, name: '운동', kind: 'exercise', sort_order: 2, icon: 'dumbbell', created_at: t },
      { id: h.water, family_id: f, name: '물 마시기', kind: 'check', sort_order: 11, icon: 'water', created_at: t },
    ],
    checks,
    workouts,
    messages: [
      { id: 'msg1', family_id: f, member_id: m.dad, day: seoulToday, body: '오늘 저녁은 다 같이 먹어요!', created_at: `${seoulToday}T09:10:00Z`, updated_at: t },
      { id: 'msg2', family_id: f, member_id: m.sis, day: seoulToday, body: '좋아요 😊', created_at: `${seoulToday}T09:30:00Z`, updated_at: t },
      { id: 'msg3', family_id: f, member_id: m.mom, day: `${prevYM}-05`, body: '다들 수고했어요', created_at: `${prevYM}-05T12:00:00Z`, updated_at: t },
    ],
  };
}

try {
  // 1) 설정 전 화면
  {
    const { ctx, page, errors } = await newPage({ config: emptyConfig });
    await page.goto(BASE);
    ok(await page.getByText('아직 데이터베이스가 연결되지 않았어요').isVisible(), '설정 전: 연결 필요 안내 표시');
    await shot(page, '00-setup-needed');
    ok(!errors.length, `설정 전: 콘솔 오류 없음 ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 1-b) Supabase 익명 로그인이 꺼져 있을 때
  {
    const { ctx, page } = await newPage();
    await ctx.addInitScript(() => { window.__MOCK_NO_ANON__ = true; });
    await page.goto(BASE);
    await page.getByText('익명 로그인').waitFor();
    ok(true, '익명 로그인 꺼짐: 설정 안내 표시');
    await shot(page, '00b-anon-disabled');
    await ctx.close();
  }

  // 2) 이름만 입력 → 가족 만들기 → 체크 → 운동 → 항목 추가
  {
    const { ctx, page, errors } = await newPage();
    await page.goto(`${BASE}#/join?code=ab12cd34`);
    await page.getByRole('button', { name: '참여하기' }).waitFor();
    ok(await page.getByText('이메일').count() === 0 && await page.getByLabel('비밀번호').count() === 1, '이메일 없이 이름과 비밀번호로 시작');
    ok(await page.getByLabel('초대 코드').inputValue() === 'AB12CD34', '초대 링크: 코드 자동 입력');
    await shot(page, '01-start-join');
    await page.getByRole('button', { name: '참여하기' }).click();
    ok(await page.getByText('가족이 부를 내 이름').isVisible(), '시작: 이름 필수');
    await page.getByLabel('내 이름').fill('지민');
    await page.getByRole('button', { name: '참여하기' }).click();
    ok(await page.getByText('비밀번호를 4자 이상').isVisible(), '시작: 비밀번호 필수');
    await page.getByLabel('비밀번호').fill('1234');
    await page.getByRole('button', { name: '참여하기' }).click();
    await page.getByText('초대 코드가 맞지 않아요').waitFor();
    ok(true, '시작: 틀린 초대 코드 안내');
    await shot(page, '02-start-join-error');
    await page.getByRole('tab', { name: '새 가족 만들기' }).click();
    ok(await page.getByLabel('가족 이름').inputValue() === '우리 가족', '새 가족: 가족 이름 기본값');
    await page.getByLabel('내 이름').fill('지민');
    await page.getByLabel('비밀번호').fill('1234');
    await page.getByText('보라').click();
    await shot(page, '02b-start-create');
    await page.getByRole('button', { name: '시작하기' }).click();
    await page.getByRole('heading', { name: '가족에게 한마디' }).waitFor();
    ok(await page.getByText('아직 남긴 말이 없어요').isVisible(), '오늘: 한마디 없음 상태');
    ok(await page.getByText('말씀').count() === 0, '오늘: 말씀 영역 없음');
    ok(await page.locator('.pw-reminder').count() === 0, '오늘: 가입 때 비밀번호를 정했으면 안내 없음');
    ok(await page.getByText('아직 운동 기록이 없어요').isVisible(), '오늘: 운동 기록 없음 상태');

    const check = page.getByRole('button', { name: '성경 읽기 완료로 표시' });
    await check.click();
    await page.getByRole('button', { name: '성경 읽기 완료 취소' }).waitFor();
    ok(true, '오늘: 성경 읽기 체크');

    await page.getByRole('button', { name: '기록하기' }).click();
    await page.getByRole('button', { name: '기록하기' }).last().click();
    ok(await page.getByText('운동 종류를 적어 주세요').waitFor({ timeout: 3000 }).then(() => true, () => false), '운동: 종류 필수');
    await page.getByLabel('운동 종류').fill('달리기');
    await page.getByLabel('시간(분)').fill('30');
    await page.getByLabel('메모').fill('한강 한 바퀴');
    await page.getByRole('dialog').getByRole('button', { name: '기록하기' }).click();
    await page.getByText('한강 한 바퀴').waitFor();
    await page.locator('.sheet-backdrop').waitFor({ state: 'detached' });
    ok(await page.getByText('30분').isVisible(), '운동: 기록 저장 후 표시');
    await shot(page, '03-today-after-first-records');

    await page.getByRole('button', { name: '달리기 기록 수정' }).click();
    await page.locator('.sheet-backdrop.open').waitFor();
    await page.waitForTimeout(350); // 열림 애니메이션과 자동 포커스가 끝난 뒤 입력
    await page.getByLabel('횟수').fill('0');
    await page.getByRole('button', { name: '저장' }).click();
    ok(await page.getByText('횟수는 1 이상의 정수').waitFor({ timeout: 3000 }).then(() => true, () => false), '운동 수정: 잘못된 횟수 거부');
    await page.getByLabel('횟수').fill('');
    await page.getByRole('button', { name: '이 기록 삭제' }).click();
    await page.getByRole('dialog', { name: '기록 삭제' }).getByRole('button', { name: '삭제' }).click();
    await page.getByText('아직 운동 기록이 없어요').waitFor();
    ok(true, '운동: 삭제');

    await page.getByRole('link', { name: '가족' }).click();
    await page.getByRole('button', { name: '항목 추가' }).click();
    await page.locator('.sheet-backdrop.open').waitFor();
    await page.waitForTimeout(350);
    await page.getByLabel('이름').fill('감사 일기');
    ok(await page.getByRole('radio', { name: '일기' }).isChecked(), '항목: 이름에 맞는 아이콘(일기) 자동 추천');
    await page.getByText('감사·기도').click();
    ok(await page.getByRole('radio', { name: '감사·기도' }).isChecked(), '항목: 아이콘 직접 고르기');
    await shot(page, '04a-habit-icon');
    await page.getByRole('button', { name: '추가', exact: true }).click();
    await page.getByText('감사 일기').waitFor();
    ok(true, '항목: 감사 일기 추가');
    ok(await page.locator('.row', { hasText: '감사 일기' }).locator('svg.habit-icon path').getAttribute('d') === await page.evaluate(async () => (await import('./js/icons.js')).ICONS.heart.d), '항목: 고른 아이콘이 항목 화면에 표시');
    await shot(page, '04-family-new');
    await page.getByRole('link', { name: '오늘' }).click();
    await page.getByRole('button', { name: '감사 일기 완료로 표시' }).waitFor();
    ok(true, '오늘: 새 항목 체크 버튼');

    // 오프라인
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.getByText('인터넷에 연결되어 있지 않아요').first().waitFor();
    ok(await page.getByRole('button', { name: '감사 일기 완료로 표시' }).isDisabled(), '오프라인: 저장 버튼 비활성');
    await shot(page, '05-offline');
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    // 서버 오류
    await page.evaluate(() => { window.__MOCK_FAIL__ = true; });
    await page.getByRole('button', { name: '감사 일기 완료로 표시' }).click();
    await page.locator('#toast[data-kind="error"]').waitFor();
    ok(await page.locator('#save-status').textContent() === '저장 실패', '오류: 저장 실패 표시');
    await page.evaluate(() => { window.__MOCK_FAIL__ = false; });

    // 새로고침 후 유지(목 백엔드 기준)
    await page.reload();
    await page.getByRole('button', { name: '성경 읽기 완료 취소' }).waitFor();
    ok(true, '새로고침 후 기록 유지');
    ok(!errors.filter((e) => !/Failed to fetch|ERR_INTERNET_DISCONNECTED/.test(e)).length, `흐름: 예상 밖 콘솔 오류 없음 ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 3) 가족 3명 데이터: 오늘·달력·상세
  for (const mobile of [true, false]) {
    const tag = mobile ? 'm' : 'd';
    const { ctx, page, errors } = await newPage({ mobile, seed: seedFamily() });
    await page.goto(`${BASE}#/today`);
    await page.getByRole('heading', { name: '가족에게 한마디' }).waitFor();
    ok(await page.getByText('저녁 먹고 아파트 앞에서').isVisible(), `[${tag}] 오늘: 동생의 운동 기록이 보임`);
    ok(await page.getByText('오늘 저녁은 다 같이 먹어요!').isVisible() && await page.getByText('좋아요 😊').isVisible(), `[${tag}] 오늘: 가족의 한마디가 보임`);
    ok(await page.getByRole('button', { name: '내 한마디 수정' }).count() === 0, `[${tag}] 다른 사람 한마디는 수정 버튼 없음`);
    await shot(page, `10-${tag}-today-family`);
    await page.goto(`${BASE}#/calendar?m=${prevYM}`);
    await page.locator('.cal-grid .cal-icon').first().waitFor();
    ok(await page.locator('.cal-cell.has-msg').count() === 1, `[${tag}] 달력: 한마디 있는 날 표시`);
    const marks = await page.locator('.cal-grid .cal-icon').count();
    ok(marks > 30, `[${tag}] 달력: 아이콘 ${marks}개`);
    const colorsUsed = await page.locator('.cal-grid .cal-icon').evaluateAll((els) => [...new Set(els.map((e) => e.style.color))].length);
    ok(colorsUsed === 3, `[${tag}] 달력: 구성원 색 ${colorsUsed}가지로 구분`);
    const overflow = await page.locator('.cal-grid button.cal-cell').evaluateAll((cells) => cells.filter((c) => {
      const r = c.getBoundingClientRect();
      const icons = [...c.querySelectorAll('.cal-icon, .mark-more')].map((i) => i.getBoundingClientRect());
      const outside = icons.some((b) => b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.bottom > r.bottom + 0.5);
      const overlap = icons.some((a, i) => icons.some((b, j) => j > i && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5));
      return outside || overlap;
    }).length);
    ok(overflow === 0, `[${tag}] 달력: 아이콘이 칸 밖으로 나가거나 겹치지 않음 (${overflow})`);
    for (const label of ['성경 읽기', '운동', '물 마시기', '한마디 있음', '엄마', '동생', '아빠']) {
      ok(await page.locator('.legend').getByText(label, { exact: true }).isVisible(), `[${tag}] 범례: ${label}`);
    }
    const aria = await page.locator('.cal-grid button.cal-cell').nth(4).getAttribute('aria-label');
    ok(/성경 읽기|운동|물 마시기/.test(aria), `[${tag}] 달력: 날짜 칸이 누가 무엇을 했는지 읽어 줌 (${aria})`);
    await shot(page, `11-${tag}-calendar`);
    await page.getByRole('button', { name: '동생', exact: true }).click();
    await page.getByRole('button', { name: '운동', exact: true }).click();
    const filtered = await page.locator('.cal-grid .cal-icon').count();
    ok(filtered > 0 && filtered < marks, `[${tag}] 필터: 동생+운동 ${filtered}개`);
    await shot(page, `12-${tag}-calendar-filtered`);
    await page.locator('.cal-grid button.cal-cell').nth(4).locator('.cal-icon').first().click();
    await page.getByRole('button', { name: '이 날짜 기록하기' }).waitFor();
    ok(await page.getByRole('dialog').locator('h3 svg.habit-icon').count() >= 3, `[${tag}] 아이콘 누르면 그날 활동 상세`);
    await shot(page, `13-${tag}-day-detail`);
    await page.getByRole('button', { name: '이 날짜 기록하기' }).click();
    await page.getByText('오늘로 돌아가기').waitFor();
    await page.locator('.sheet-backdrop').waitFor({ state: 'detached' });
    ok(true, `[${tag}] 상세 → 지난 날짜 기록 화면`);
    await page.goto(`${BASE}#/family`);
    await page.getByText('K7PM 3XQA').waitFor();
    ok(await page.locator('.sheet-backdrop').count() === 0, `[${tag}] 화면 이동 시 열린 시트 정리`);
    await shot(page, `14-${tag}-family`);
    ok(!errors.length, `[${tag}] 콘솔 오류 없음 ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 4) 가족에게 한마디: 남기기·수정·삭제
  {
    const seed = seedFamily();
    seed.messages = [];
    const { ctx, page, errors } = await newPage({ seed });
    await page.goto(`${BASE}#/today`);
    await page.getByRole('button', { name: '한마디 남기기' }).click();
    await page.locator('.sheet-backdrop.open').waitFor();
    await page.waitForTimeout(350);
    await page.getByRole('dialog').getByRole('button', { name: '남기기' }).click();
    ok(await page.getByText('남길 말을 적어 주세요').isVisible(), '한마디: 빈 내용 거부');
    await page.getByRole('textbox', { name: '한마디' }).fill('다들 오늘도 힘내요\n사랑해요');
    ok(await page.getByText('15/300').isVisible(), '한마디: 글자 수 표시');
    await shot(page, '20-message-sheet');
    await page.getByRole('dialog').getByRole('button', { name: '남기기' }).click();
    await page.locator('.sheet-backdrop').waitFor({ state: 'detached' });
    ok(await page.getByText('사랑해요').isVisible(), '한마디: 남긴 뒤 바로 보임');
    await shot(page, '21-message-today');
    await page.getByRole('button', { name: '내 한마디 수정' }).click();
    await page.locator('.sheet-backdrop.open').waitFor();
    await page.waitForTimeout(350);
    await page.getByRole('textbox', { name: '한마디' }).fill('다들 오늘도 힘내요!');
    await page.getByRole('button', { name: '저장' }).click();
    await page.getByText('다들 오늘도 힘내요!').waitFor();
    ok(true, '한마디: 수정');
    await page.locator('.sheet-backdrop').waitFor({ state: 'detached' });
    await page.reload();
    await page.getByText('다들 오늘도 힘내요!').waitFor();
    ok(true, '한마디: 새로고침 후 유지');
    await page.getByRole('button', { name: '내 한마디 수정' }).click();
    await page.getByRole('button', { name: '이 한마디 삭제' }).click();
    await page.getByRole('dialog', { name: '한마디 삭제' }).getByRole('button', { name: '삭제' }).click();
    await page.getByText('아직 남긴 말이 없어요').waitFor();
    ok(true, '한마디: 삭제');
    ok(!errors.length, `한마디: 콘솔 오류 없음 ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 6) 같은 이름 막기 + 비밀번호로 새 휴대폰에서 들어오기
  {
    const seed = seedFamily();
    const { ctx, page, errors } = await newPage({ seed });
    // 비밀번호가 없는 기존 구성원에게 안내
    await page.goto(`${BASE}#/today`);
    await page.locator('.pw-reminder').waitFor();
    ok(true, '비밀번호 없음: 오늘 화면에 안내');
    // 내 이름을 가족 중 다른 사람 이름으로 바꾸기 불가
    await page.goto(`${BASE}#/family`);
    await page.getByRole('button', { name: /엄마/ }).first().click();
    await page.locator('.sheet-backdrop.open').waitFor();
    await page.waitForTimeout(350);
    await page.getByLabel('내 이름').fill(' 아빠 ');
    await page.getByRole('button', { name: '저장' }).click();
    ok(await page.getByText('가족 중에 같은 이름이 있어요').isVisible(), '이름: 가족 안 같은 이름으로 변경 불가');
    await page.getByRole('button', { name: '닫기' }).click();
    await page.locator('.sheet-backdrop').waitFor({ state: 'detached' });

    // 비밀번호 정하기
    ok(await page.getByRole('button', { name: /비밀번호.*아직 없음/ }).isVisible(), '비밀번호: 처음엔 없음 표시');
    await page.getByRole('button', { name: /비밀번호/ }).click();
    await page.locator('.sheet-backdrop.open').waitFor();
    await page.waitForTimeout(350);
    await page.getByLabel('새 비밀번호').fill('12');
    await page.getByRole('button', { name: '저장' }).click();
    ok(await page.getByText('비밀번호를 4자 이상').isVisible(), '비밀번호: 너무 짧으면 거부');
    await page.getByLabel('새 비밀번호').fill('엄마1234');
    await page.getByRole('button', { name: '보기' }).click();
    ok(await page.getByLabel('새 비밀번호').getAttribute('type') === 'text', '비밀번호: 보기 버튼');
    await shot(page, '30-password-sheet');
    await page.getByRole('button', { name: '저장' }).click();
    await page.locator('.sheet-backdrop').waitFor({ state: 'detached' });
    ok(await page.getByRole('button', { name: /비밀번호.*설정됨/ }).isVisible(), '비밀번호: 설정됨 표시');

    // 새 휴대폰: 이 기기의 열쇠(세션)가 바뀐 상황을 흉내
    await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('mock-db'));
      const user = { id: 'u-new-phone', is_anonymous: true };
      db.users.push(user);
      db.session = { user };
      localStorage.setItem('mock-db', JSON.stringify(db));
    });
    await page.goto(`${BASE}#/join?code=K7PM3XQA`);
    await page.reload();
    await page.getByRole('button', { name: '참여하기' }).waitFor();
    await page.getByLabel('내 이름').fill('엄마');
    await page.getByLabel('비밀번호').fill('9999');
    await page.getByRole('button', { name: '참여하기' }).click();
    await page.getByText("이 가족에 이미 '엄마'").waitFor();
    ok(true, '새 기기: 같은 이름으로 참여 막고 로그인 안내');
    await shot(page, '31-name-taken');
    await page.getByRole('button', { name: '이미 가족이에요? 로그인' }).click();
    ok(await page.getByLabel('초대 코드').inputValue() === 'K7PM3XQA', '로그인: 초대 코드 자동 입력');
    await page.getByLabel('내 이름').fill('엄마');
    await page.getByLabel('비밀번호').fill('틀린비번');
    await page.getByRole('button', { name: '들어가기' }).click();
    await page.getByText('이름이나 비밀번호가 맞지 않아요').waitFor();
    ok(true, '로그인: 틀린 비밀번호 거부');
    await page.getByLabel('내 이름').fill('아빠');
    await page.getByLabel('비밀번호').fill('1234');
    await page.getByRole('button', { name: '들어가기' }).click();
    await page.getByText("'아빠'님은 아직 비밀번호를 정하지 않았어요").waitFor();
    ok(true, '로그인: 비밀번호 없는 사람 안내');
    await page.getByLabel('내 이름').fill('엄마');
    await page.getByLabel('비밀번호').fill('엄마1234');
    await shot(page, '32-login');
    await page.getByRole('button', { name: '들어가기' }).click();
    await page.getByRole('heading', { name: '가족에게 한마디' }).waitFor();
    await page.goto(`${BASE}#/family`);
    ok(await page.getByRole('heading', { name: '우리집' }).isVisible(), '로그인: 예전 가족 공간으로 돌아옴');
    ok(await page.getByRole('button', { name: /엄마.*나/ }).isVisible(), '로그인: 예전 이름(엄마)으로 인식');
    ok(!errors.length, `로그인: 콘솔 오류 없음 ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 7) 관리자 비밀번호 초기화 → 임시 비밀번호로 새 휴대폰 로그인 → 새 비밀번호 정하기
  {
    const seed = seedFamily();
    seed.passwords = [{ member_id: 'm-mom', pw: '엄마1234' }, { member_id: 'm-sis', pw: '잊어버린비번' }];
    const { ctx, page, errors } = await newPage({ seed });
    await page.goto(`${BASE}#/family`);
    const appSrc = await (await fetch(`${BASE}js/app.js`)).text();
    ok(appSrc.includes('이름과 비밀번호를 정하면') && !appSrc.includes('이름만 입력'), '초대 안내: 비밀번호까지 안내');
    await page.getByRole('button', { name: /동생/ }).click();
    await page.getByRole('button', { name: '비밀번호 초기화' }).click();
    await page.getByRole('dialog', { name: '비밀번호 초기화' }).getByRole('button', { name: '초기화' }).click();
    const codeEl = page.locator('.temp-code');
    await codeEl.waitFor();
    const temp = (await codeEl.textContent()).trim();
    ok(/^[0-9]{6}$/.test(temp), `초기화: 6자리 임시 비밀번호 표시 (${temp})`);
    await page.waitForTimeout(450);
    ok(await page.locator('.sheet').count() === 1, '초기화: 임시 비밀번호 창 하나만 열림');
    await shot(page, '40-temp-password');
    await page.getByRole('button', { name: '알려 줬어요' }).click();
    await page.locator('.sheet-backdrop').waitFor({ state: 'detached' });

    // 동생이 원래 쓰던 휴대폰: 초기화 안내가 보임
    await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('mock-db'));
      db.session = { user: { id: 'u-sis' } };
      localStorage.setItem('mock-db', JSON.stringify(db));
    });
    await page.goto(`${BASE}#/today`);
    await page.reload();
    await page.getByText('관리자가').first().waitFor();
    ok(await page.getByText('내 비밀번호를 초기화했어요').isVisible(), '당사자: 관리자가 초기화했다는 안내');
    await shot(page, '41-reset-notice');

    // 동생의 새 휴대폰: 임시 비밀번호로 로그인 → 바로 새 비밀번호 정하기
    await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem('mock-db'));
      const user = { id: 'u-sis-new', is_anonymous: true };
      db.users.push(user);
      db.session = { user };
      localStorage.setItem('mock-db', JSON.stringify(db));
    });
    await page.goto(`${BASE}#/join?code=K7PM3XQA`);
    await page.reload();
    await page.getByRole('button', { name: '이미 가족이에요? 로그인' }).click();
    await page.getByLabel('내 이름').fill('동생');
    await page.getByLabel('비밀번호').fill('잊어버린비번');
    await page.getByRole('button', { name: '들어가기' }).click();
    await page.getByText('이름이나 비밀번호가 맞지 않아요').waitFor();
    ok(true, '로그인: 초기화 전 비밀번호는 거부');
    await page.getByLabel('비밀번호').fill(temp);
    await page.getByRole('button', { name: '들어가기' }).click();
    await page.getByRole('dialog', { name: '새 비밀번호 정하기' }).waitFor();
    ok(true, '로그인: 임시 비밀번호로 들어오면 새 비밀번호 정하기가 바로 열림');
    await page.waitForTimeout(350);
    await shot(page, '42-must-change');
    await page.getByRole('textbox', { name: '새 비밀번호' }).fill('동생새비번');
    await page.getByRole('button', { name: '저장' }).click();
    await page.locator('.sheet-backdrop').waitFor({ state: 'detached' });
    ok(await page.locator('.pw-reminder').count() === 0, '새 비밀번호를 정하면 안내가 사라짐');
    ok(!errors.length, `초기화: 콘솔 오류 없음 ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 8) 오늘 요약·가족 모두 완료·🔥 연속 기록
  {
    const seed = seedFamily();
    const t = new Date().toISOString();
    const back = (n) => { const d = new Date(`${seoulToday}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    seed.checks = [
      ...[0, 1, 2, 3].map((n) => ({ id: `cm${n}`, family_id: 'fam-1', habit_id: 'h-bible', member_id: 'm-mom', day: back(n), note: null, created_at: t })),
      ...[0, 1].map((n) => ({ id: `cs${n}`, family_id: 'fam-1', habit_id: 'h-bible', member_id: 'm-sis', day: back(n), note: null, created_at: t })),
      { id: 'cd0', family_id: 'fam-1', habit_id: 'h-bible', member_id: 'm-dad', day: back(0), note: null, created_at: t },
      ...[1, 2].map((n) => ({ id: `cw${n}`, family_id: 'fam-1', habit_id: 'h-water', member_id: 'm-mom', day: back(n), note: null, created_at: t })),
    ];
    seed.workouts = [];
    seed.passwords = [{ member_id: 'm-mom', pw: '엄마1234' }];
    const { ctx, page, errors } = await newPage({ seed });
    await page.goto(`${BASE}#/today`);
    await page.getByText('오늘 우리 가족 모두 성경 읽기 완료!').waitFor();
    ok(true, '가족 모두 완료: 축하 표시');
    ok(await page.locator('.summary-text').innerText() === '오늘 나는 3개 중 1개 했어요', '요약: 오늘 내 진행 상황');
    await page.locator('.streak').first().waitFor();
    const bibleRow = page.locator('.habit-row', { hasText: '성경 읽기' });
    ok((await bibleRow.locator('.streak').innerText()).includes('연속 4일째'), '연속: 내 성경 읽기 🔥 연속 4일째');
    ok((await bibleRow.locator('.who-chip', { hasText: '동생' }).innerText()).includes('🔥2'), '연속: 동생 칩에 🔥2');
    ok(await bibleRow.locator('.who-chip', { hasText: '아빠' }).locator('.who-streak').count() === 0, '연속: 하루만 한 사람은 불꽃 없음');
    const waterRow = page.locator('.habit-row', { hasText: '물 마시기' });
    ok((await waterRow.locator('.streak.waiting').innerText()).includes('2일 연속 중'), '연속: 아직 안 했으면 이어 가는 중 표시');
    const sectionOrder = await page.locator('.section-title').allInnerTexts();
    ok(sectionOrder.indexOf('기록') < sectionOrder.indexOf('가족에게 한마디'), '오늘 화면: 기록이 한마디보다 위');
    const border = await page.getByRole('button', { name: '물 마시기 완료로 표시' }).evaluate((el) => getComputedStyle(el).borderTopColor);
    ok(!/rgba?\(0, 0, 0/.test(border), `빈 체크 버튼이 내 색 테두리 (${border})`);
    await shot(page, '50-today-streak');
    await page.getByRole('button', { name: '물 마시기 완료로 표시' }).click();
    await page.getByRole('button', { name: '물 마시기 완료 취소' }).waitFor();
    await page.locator('.habit-row', { hasText: '물 마시기' }).getByText('연속 3일째').waitFor();
    ok(true, '연속: 체크하면 바로 3일째로 바뀜');
    ok(await page.locator('.summary-text').innerText() === '오늘 나는 3개 중 2개 했어요', '요약: 체크하면 바로 반영');
    ok(!errors.length, `연속: 콘솔 오류 없음 ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 5) PWA: 서비스 워커 등록과 manifest
  {
    const { ctx, page } = await newPage({ sw: 'allow', config: emptyConfig });
    await page.goto(BASE);
    const reg = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return Boolean(r.active); });
    ok(reg, 'PWA: 서비스 워커 활성');
    const cached = await page.evaluate(async () => (await (await caches.open('haru-v9')).keys()).length);
    ok(cached >= 15, `PWA: 앱 파일 ${cached}개 캐시`);
    const manifest = await (await page.request.get(`${BASE}manifest.webmanifest`)).json();
    ok(manifest.display === 'standalone' && manifest.icons.length === 3, 'PWA: manifest 유효');
    await ctx.close();
  }
} catch (e) {
  failures++;
  console.error('FAIL - 예외:', e);
} finally {
  await browser.close();
  server.kill();
}
console.log(failures ? `\n실패 ${failures}건` : '\n모든 화면 테스트 통과');
process.exit(failures ? 1 : 0);
