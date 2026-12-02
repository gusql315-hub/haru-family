import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import * as api from './api.js';
import * as D from './dates.js';
import { COLORS, colorName } from './colors.js';
import { ICONS, ICON_KEYS, iconKeyOf, iconSvg, suggestIcon } from './icons.js';
import {
  h, clear, toast, saving, saveStatusEl, closeAllSheets, friendlyError, openSheet, confirmSheet, field, busy,
} from './ui.js';

const configured = Boolean(SUPABASE_URL && SUPABASE_KEY);
const INVITE_KEY = 'haru.pendingInvite';
const FILTER_KEY = 'haru.calendarFilter';

const state = {
  phase: 'loading',        // loading | ready
  bootError: null,
  session: null,
  me: null,
  family: null,
  members: [],
  habits: [],
  hasPassword: true,       // 내 비밀번호를 정했는지
  mustChangePw: false,     // 관리자가 초기화해서 새 비밀번호를 정해야 하는지
  pwResetAt: null,
  movedAway: false,        // 다른 기기에서 로그인해 이 기기에서 빠졌는지
  data: { checks: [], workouts: [], messages: [] },
  loadedMonth: null,
  monthLoading: null,
  monthError: null,
  channel: null,
  realtime: 'off',         // off | connecting | on | error
  online: navigator.onLine,
  installEvent: null,
  pending: new Set(),      // 저장 중인 체크 버튼 키
  streaks: null,           // { day, map: Map('구성원:항목' → { streak, done }) }
  streakLoading: null,
  streakFailed: null,
  filter: loadFilter(),
};

const root = document.getElementById('app');

// ── 유틸 ──────────────────────────────────────────────
const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 저장 불가 환경 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* noop */ } },
};
function loadFilter() {
  try {
    const f = JSON.parse(localStorage.getItem(FILTER_KEY) || '{}');
    return { members: Array.isArray(f.members) ? f.members : [], habit: typeof f.habit === 'string' ? f.habit : 'all' };
  } catch { return { members: [], habit: 'all' }; }
}
function saveFilter() { storage.set(FILTER_KEY, JSON.stringify(state.filter)); }
const memberById = (id) => state.members.find((m) => m.id === id);
const habitById = (id) => state.habits.find((x) => x.id === id);
const exerciseHabit = () => state.habits.find((x) => x.kind === 'exercise');
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const inviteLink = (code) => `${location.origin}${location.pathname}#/join?code=${code}`;

function swatch(color, extra = '') {
  return h('span', { class: `swatch ${extra}`, style: { '--c': color }, 'aria-hidden': 'true' });
}

// ── 라우팅 ────────────────────────────────────────────
function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  return { path: path || 'today', params: new URLSearchParams(qs || '') };
}
function go(path, params = {}) {
  const qs = new URLSearchParams(params).toString();
  const next = `#/${path}${qs ? `?${qs}` : ''}`;
  if (location.hash === next) render();
  else location.hash = next;
}
function captureInvite() {
  const { path, params } = parseRoute();
  if (path === 'join') {
    const code = (params.get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (code) storage.set(INVITE_KEY, code);
    history.replaceState(null, '', `${location.pathname}#/today`);
    return true;
  }
  return false;
}
window.addEventListener('hashchange', () => {
  closeAllSheets();
  if (captureInvite() && state.me) toast('이미 가족 공간에 참여하고 있어요.');
  render();
  window.scrollTo(0, 0);
});

// ── 시작 ──────────────────────────────────────────────
async function boot() {
  captureInvite();
  if (!configured) { state.phase = 'ready'; render(); return; }
  render();
  let createClient;
  try {
    ({ createClient } = await import('@supabase/supabase-js'));
  } catch (e) {
    console.error(e);
    state.bootError = 'network';
    state.phase = 'ready';
    render();
    return;
  }
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  api.setClient(sb);

  // 가입 화면 없이, 이 기기 전용 익명 계정으로 시작합니다. 세션은 이 브라우저에 보관됩니다.
  sb.auth.onAuthStateChange((event, session) => {
    const prevUid = state.session?.user?.id;
    state.session = session;
    // supabase-js 안내에 따라 콜백 안에서 다른 호출을 기다리지 않고 다음 틱으로 넘깁니다.
    if (!session) {
      setTimeout(() => { resetFamily(); startAnonymous(); });
      return;
    }
    if (event === 'INITIAL_SESSION' || session.user.id !== prevUid) setTimeout(afterLogin);
  });
}

async function startAnonymous() {
  state.phase = 'loading';
  render();
  try {
    await api.signInAnonymously(); // 성공하면 onAuthStateChange(SIGNED_IN) → afterLogin
  } catch (e) {
    console.error(e);
    state.bootError = /anonymous/i.test(String(e?.message || e?.code || '')) ? 'anon-disabled' : friendlyError(e);
    state.phase = 'ready';
    render();
  }
}

function resetFamily() {
  if (state.channel) { api.client().removeChannel(state.channel); state.channel = null; }
  Object.assign(state, {
    me: null, family: null, members: [], habits: [], hasPassword: true, mustChangePw: false, pwResetAt: null, data: { checks: [], workouts: [], messages: [] },
    loadedMonth: null, monthLoading: null, monthError: null, realtime: 'off',
    streaks: null, streakLoading: null, streakFailed: null,
  });
}

async function afterLogin() {
  state.phase = 'loading';
  render();
  try {
    await loadBase();
    state.bootError = null;
  } catch (e) {
    console.error(e);
    state.bootError = friendlyError(e);
  }
  state.phase = 'ready';
  render();
}

async function loadBase() {
  const base = await api.loadBase(state.session.user.id);
  if (!base.me) {
    if (state.me) state.movedAway = true; // 같은 구성원이 다른 기기에서 로그인함
    resetFamily();
    return;
  }
  state.movedAway = false;
  const familyChanged = state.family?.id !== base.family.id;
  Object.assign(state, base);
  if (familyChanged) {
    state.loadedMonth = null;
    subscribe();
  }
}

async function loadMonth(ym) {
  state.monthLoading = ym;
  try {
    const d = await api.loadMonth(state.family.id, ym);
    if (state.monthLoading !== ym) return;
    state.data = d;
    state.loadedMonth = ym;
    state.monthError = null;
  } catch (e) {
    console.error(e);
    if (state.monthLoading === ym) state.monthError = friendlyError(e);
  } finally {
    if (state.monthLoading === ym) state.monthLoading = null;
    render();
  }
}

// 현재 화면이 필요로 하는 달의 데이터가 있는지 확인. 없으면 불러오기를 시작하고 false 반환
function ensureMonth(ym) {
  if (state.loadedMonth === ym) return true;
  if (state.monthLoading !== ym && !(state.monthError && state.monthLoading === null && state.lastFailedMonth === ym)) {
    state.lastFailedMonth = ym;
    loadMonth(ym);
  }
  return false;
}

// ── 연속 기록 ─────────────────────────────────────────
function invalidateStreaks() { state.streaks = null; state.streakFailed = null; }
function ensureStreaks(day) {
  if (state.streaks?.day === day || state.streakLoading === day || state.streakFailed === day || !state.online) return;
  loadStreaks(day);
}
async function loadStreaks(day) {
  state.streakLoading = day;
  try {
    const rows = await api.familyStreaks(day);
    if (state.streakLoading !== day) return;
    state.streaks = { day, map: new Map((rows || []).map((r) => [`${r.member_id}:${r.habit_id}`, { streak: r.streak, done: r.done_on_day }])) };
  } catch (e) {
    console.error('streaks failed', e);
    state.streakFailed = day; // 연속 기록은 부가 정보라 실패해도 화면은 그대로 둠
  } finally {
    if (state.streakLoading === day) { state.streakLoading = null; render(); }
  }
}
function streakOf(memberId, habitId, day) {
  if (state.streaks?.day !== day) return null;
  return state.streaks.map.get(`${memberId}:${habitId}`) || null;
}
function streakBadge(habit, day) {
  const s = streakOf(state.me.id, habit.id, day);
  if (!s || s.streak < 2) return null;
  return s.done
    ? h('span', { class: 'streak', title: `${s.streak}일 연속으로 했어요` }, h('span', { 'aria-hidden': 'true' }, '🔥'), `연속 ${s.streak}일째`)
    : h('span', { class: 'streak waiting', title: `어제까지 ${s.streak}일 연속. 이날 하면 이어져요.` }, h('span', { 'aria-hidden': 'true' }, '🔥'), `${s.streak}일 연속 중`);
}

// ── 실시간 반영 ───────────────────────────────────────
let refreshTimer = null;
let refreshBase = false;
function refreshSoon(base = false) {
  refreshBase = refreshBase || base;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const doBase = refreshBase;
    refreshBase = false;
    if (!state.family || !state.online) return;
    try {
      if (doBase) await loadBase();
      if (!state.me) { render(); return; }
      if (state.loadedMonth) {
        const d = await api.loadMonth(state.family.id, state.loadedMonth);
        state.data = d;
      }
      invalidateStreaks();
      render();
    } catch (e) {
      console.error('refresh failed', e);
    }
  }, 300);
}

function subscribe() {
  const sb = api.client();
  if (state.channel) sb.removeChannel(state.channel);
  const fid = state.family.id;
  const ch = sb.channel(`family-${fid}`);
  const baseTables = new Set(['habits', 'members', 'families']);
  for (const table of ['checks', 'workouts', 'messages', 'habits', 'members']) {
    for (const event of ['INSERT', 'UPDATE']) {
      ch.on('postgres_changes', { event, schema: 'public', table, filter: `family_id=eq.${fid}` }, () => refreshSoon(baseTables.has(table)));
    }
    // 삭제 이벤트는 필터를 쓸 수 없어 기본키만 전달됩니다. 우리 가족 데이터일 때만 다시 불러옵니다.
    ch.on('postgres_changes', { event: 'DELETE', schema: 'public', table }, (p) => {
      const id = p.old?.id;
      const known = table === 'habits' ? state.habits : table === 'members' ? state.members : state.data[table];
      if (id && known?.some((r) => r.id === id)) refreshSoon(baseTables.has(table));
      if (table === 'members' && id === state.me?.id) refreshSoon(true);
    });
  }
  ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'families', filter: `id=eq.${fid}` }, () => refreshSoon(true));
  state.realtime = 'connecting';
  ch.subscribe((status) => {
    if (status === 'SUBSCRIBED') state.realtime = 'on';
    else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') state.realtime = 'error';
    else if (status === 'CLOSED') state.realtime = 'off';
    const el = document.getElementById('realtime-status');
    if (el) el.replaceWith(realtimeStatus());
  });
  state.channel = ch;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.family) refreshSoon(true);
});
window.addEventListener('online', () => {
  state.online = true;
  render();
  if (state.family) refreshSoon(true);
  else if (state.bootError === 'network') location.reload();
});
window.addEventListener('offline', () => { state.online = false; render(); });
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); state.installEvent = e; });
window.addEventListener('appinstalled', () => { state.installEvent = null; toast('홈 화면에 추가했어요.'); });

// ── 화면 그리기 ───────────────────────────────────────
function render() {
  clear(root);
  if (!configured) return root.append(setupNeededView());
  if (state.bootError === 'network') return root.append(loadErrorView());
  if (state.phase === 'loading') return root.append(h('div', { class: 'boot' }, h('div', { class: 'boot-mark', 'aria-hidden': 'true' }), h('p', null, '불러오는 중…')));
  if (state.bootError === 'anon-disabled') return root.append(anonDisabledView());
  if (state.bootError) return root.append(retryView(state.bootError));
  if (!state.session) return root.append(h('div', { class: 'boot' }, h('div', { class: 'boot-mark', 'aria-hidden': 'true' }), h('p', null, '불러오는 중…')));
  if (!state.me) return root.append(onboardingView());
  root.append(shellView());
}

function offlineBanner() {
  if (state.online) return null;
  return h('div', { class: 'banner', role: 'status' }, '인터넷에 연결되어 있지 않아요. 기록을 저장할 수 없고, 연결되면 최신 기록을 다시 불러옵니다.');
}

function setupNeededView() {
  return h('main', { class: 'center-page' },
    h('h1', { class: 'title' }, '하루함께'),
    h('p', { class: 'lead' }, '아직 데이터베이스가 연결되지 않았어요.'),
    h('div', { class: 'group' },
      h('div', { class: 'group-body prose' },
        h('p', null, '가족 간 기록 공유를 위해 Supabase 프로젝트가 필요합니다. 연결 전에는 로그인과 기록 저장이 동작하지 않습니다.'),
        h('ol', null,
          h('li', null, 'Supabase에서 새 프로젝트를 만듭니다.'),
          h('li', null, 'SQL Editor에서 supabase/schema.sql을 실행합니다.'),
          h('li', null, '.env에 SUPABASE_URL과 SUPABASE_PUBLISHABLE_KEY를 적고 npm run config를 실행합니다.'),
        ),
        h('p', { class: 'hint' }, '자세한 방법은 README.md에 있습니다.'),
      ),
    ),
  );
}

function loadErrorView() {
  return h('main', { class: 'center-page' },
    h('h1', { class: 'title' }, '하루함께'),
    h('p', { class: 'lead' }, '앱을 시작하지 못했어요.'),
    h('p', { class: 'muted' }, '인터넷 연결을 확인한 뒤 다시 시도해 주세요.'),
    h('button', { class: 'btn primary', type: 'button', onclick: () => location.reload() }, '다시 시도'),
  );
}

function retryView(message) {
  return h('main', { class: 'center-page' },
    h('h1', { class: 'title' }, '하루함께'),
    h('p', { class: 'lead' }, '시작하지 못했어요.'),
    h('p', { class: 'muted' }, message),
    h('button', { class: 'btn primary', type: 'button', onclick: () => { state.bootError = null; return state.session ? afterLogin() : startAnonymous(); } }, '다시 시도'),
  );
}

function anonDisabledView() {
  return h('main', { class: 'center-page' },
    h('h1', { class: 'title' }, '하루함께'),
    h('p', { class: 'lead' }, '아직 시작할 수 없어요.'),
    h('div', { class: 'group' },
      h('div', { class: 'group-body prose' },
        h('p', null, '가입 없이 쓰려면 Supabase에서 "익명 로그인"을 켜야 해요.'),
        h('p', { class: 'hint' }, 'Supabase 대시보드 → Authentication → Sign In / Providers → Allow anonymous sign-ins'),
      ),
    ),
    h('button', { class: 'btn primary', type: 'button', onclick: () => location.reload() }, '다시 시도'),
  );
}

// ── 가족 공간 연결 ────────────────────────────────────
function colorPicker(selected, onChange, takenBy = {}) {
  const name = `color-${Math.random().toString(36).slice(2, 7)}`;
  return h('div', { class: 'color-picker', role: 'radiogroup', 'aria-label': '내 색상' },
    COLORS.map((c) => {
      const taken = takenBy[c.hex.toLowerCase()];
      const input = h('input', { type: 'radio', name, value: c.hex, checked: c.hex.toLowerCase() === selected.toLowerCase(), onchange: () => onChange(c.hex) });
      return h('label', { class: 'color-opt', title: c.name },
        input,
        h('span', { class: 'color-dot', style: { '--c': c.hex } }),
        h('span', { class: 'color-name' }, taken ? `${c.name} · ${taken}` : c.name),
      );
    }),
  );
}

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const PW_MIN = 4;

function passwordInput(autocomplete) {
  const input = h('input', { type: 'password', maxlength: '64', autocomplete, placeholder: `${PW_MIN}자 이상` });
  const toggle = h('button', {
    class: 'text-btn pw-toggle', type: 'button', 'aria-pressed': 'false',
    onclick: () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.textContent = show ? '숨기기' : '보기';
      toggle.setAttribute('aria-pressed', String(show));
    },
  }, '보기');
  return { input, wrap: h('div', { class: 'pw-wrap' }, input, toggle) };
}

function pwField(label, pw, hint) {
  const f = field(label, pw.input, hint);
  pw.input.replaceWith(pw.wrap);
  pw.wrap.prepend(pw.input);
  return f;
}

function onboardingView() {
  const pending = storage.get(INVITE_KEY);
  let mode = pending ? 'join' : 'create';   // create | join | login
  let color = COLORS[0].hex;
  const wrap = h('main', { class: 'center-page' });

  const head = (lead) => h('div', { class: 'auth-head' },
    h('div', { class: 'app-mark', 'aria-hidden': 'true' }),
    h('h1', { class: 'title' }, '하루함께'),
    h('p', { class: 'lead' }, lead),
  );
  const movedNote = () => (state.movedAway
    ? h('p', { class: 'note warn', role: 'status' }, '다른 휴대폰에서 같은 이름으로 로그인해서 이 기기에서는 로그아웃됐어요. 이 기기에서 다시 쓰려면 이름과 비밀번호로 들어오세요.')
    : null);

  const drawLogin = () => {
    const err = h('p', { class: 'form-error', role: 'alert' });
    const code = h('input', { type: 'text', maxlength: '9', placeholder: '8자리 코드', autocapitalize: 'characters', autocomplete: 'off', value: pending || '', class: 'code-input' });
    const myName = h('input', { type: 'text', maxlength: '20', autocomplete: 'username', placeholder: '가족 공간에서 쓰는 이름' });
    const pw = passwordInput('current-password');
    const btn = h('button', { class: 'btn primary wide', type: 'submit' }, '들어가기');
    const form = h('form', {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        const cd = code.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
        const nm = myName.value.trim();
        if (cd.length !== 8) { err.textContent = '초대 코드 8자리를 확인해 주세요.'; return; }
        if (!nm) { err.textContent = '이름을 적어 주세요.'; return; }
        if (!pw.input.value) { err.textContent = '비밀번호를 적어 주세요.'; return; }
        busy(btn, true, '확인 중…');
        try {
          const res = await api.loginMember(cd, nm, pw.input.value);
          if (!res.ok) {
            err.textContent = {
              invalid_code: '초대 코드가 맞지 않아요. 가족에게 받은 링크로 들어오면 자동으로 채워져요.',
              wrong_login: '이름이나 비밀번호가 맞지 않아요.',
              no_password: `'${nm}'님은 아직 비밀번호를 정하지 않았어요. 원래 쓰던 휴대폰의 가족 탭 → 설정에서 비밀번호를 먼저 정해 주세요.`,
              locked: '비밀번호를 여러 번 틀려서 15분 동안 잠겼어요. 잠시 뒤에 다시 시도해 주세요.',
              temp_expired: '임시 비밀번호는 24시간이 지나 쓸 수 없어요. 관리자에게 다시 초기화해 달라고 해 주세요.',
              too_many_attempts: '시도가 너무 많아요. 10분 뒤에 다시 시도해 주세요.',
              already_in_family: '이 기기는 이미 가족 공간에 참여하고 있어요.',
            }[res.error] || '들어가지 못했어요.';
            busy(btn, false);
            return;
          }
          storage.del(INVITE_KEY);
          await afterLogin();
          if (state.mustChangePw) passwordSheet();
          else toast(`${state.me?.display_name || nm}님, 어서 오세요. 예전 기록을 그대로 쓸 수 있어요.`);
        } catch (ex) {
          err.textContent = friendlyError(ex);
          busy(btn, false);
        }
      },
    },
    field('초대 코드', code, '가족에게 받은 링크로 들어오면 자동으로 채워져요.'),
    field('내 이름', myName),
    pwField('비밀번호', pw),
    err,
    btn,
    h('p', { class: 'hint' }, '이 휴대폰으로 들어오면, 원래 쓰던 휴대폰은 자동으로 로그아웃돼요.'),
    );
    wrap.append(
      head('이미 가족 공간에 있다면 이름과 비밀번호로 들어와요.'),
      movedNote(),
      offlineBanner(),
      form,
      h('button', { class: 'text-btn center', type: 'button', onclick: () => { mode = pending ? 'join' : 'create'; draw(); } }, '처음 시작하는 거라면 여기를 눌러요'),
    );
  };

  const draw = () => {
    clear(wrap);
    if (mode === 'login') { drawLogin(); return; }
    const err = h('p', { class: 'form-error', role: 'alert' });
    const myName = h('input', { type: 'text', maxlength: '20', placeholder: '예: 엄마, 지민', autocomplete: 'username' });
    const pw = passwordInput('new-password');
    const famName = h('input', { type: 'text', maxlength: '40', placeholder: '예: 우리집', value: '우리 가족' });
    const code = h('input', { type: 'text', maxlength: '9', placeholder: '8자리 코드', autocapitalize: 'characters', autocomplete: 'off', value: pending || '', class: 'code-input' });
    const btn = h('button', { class: 'btn primary wide', type: 'submit' }, mode === 'create' ? '시작하기' : '참여하기');

    const form = h('form', {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        const nm = myName.value.trim();
        const password = pw.input.value;
        if (!nm) { err.textContent = '가족이 부를 내 이름을 적어 주세요.'; return; }
        if (password.length < PW_MIN) { err.textContent = `비밀번호를 ${PW_MIN}자 이상 정해 주세요.`; return; }
        if (mode === 'create' && !famName.value.trim()) { err.textContent = '가족 이름을 적어 주세요.'; return; }
        const cd = code.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (mode === 'join' && cd.length !== 8) { err.textContent = '초대 코드 8자리를 확인해 주세요.'; return; }
        busy(btn, true, '연결 중…');
        try {
          if (mode === 'create') {
            await api.createFamily(famName.value.trim(), nm, color);
          } else {
            const res = await api.joinFamily(cd, nm, color);
            if (!res.ok) {
              err.textContent = {
                invalid_code: '초대 코드가 맞지 않아요. 가족에게 받은 코드를 다시 확인해 주세요.',
                too_many_attempts: '시도가 너무 많아요. 10분 뒤에 다시 시도해 주세요.',
                already_in_family: '이미 가족 공간에 참여하고 있어요.',
                name_taken: `이 가족에 이미 '${nm}'이(가) 있어요. 본인이라면 아래 '이미 가족이에요? 로그인'을 눌러 주세요. 아니라면 다른 이름을 적어 주세요.`,
              }[res.error] || '참여하지 못했어요.';
              busy(btn, false);
              return;
            }
          }
          try { await api.setMyPassword(password); } catch (pe) { console.error(pe); } // 실패하면 가족 탭에서 다시 정하도록 안내됨
          storage.del(INVITE_KEY);
          await afterLogin();
          toast(mode === 'create' ? '시작했어요. 가족 탭에서 가족을 초대할 수 있어요.' : '가족 공간에 참여했어요.');
        } catch (ex) {
          err.textContent = friendlyError(ex);
          busy(btn, false);
        }
      },
    },
    field('내 이름', myName, '가족에게 보이는 이름이에요. 한 가족 안에서 같은 이름은 한 명만 쓸 수 있어요.'),
    pwField('비밀번호', pw, '휴대폰을 바꿨을 때 이름과 함께 넣으면 내 기록으로 돌아와요.'),
    mode === 'create' ? field('가족 이름', famName, '나중에 가족 탭에서 바꿀 수 있어요.') : field('초대 코드', code, '가족에게 받은 링크로 들어오면 자동으로 채워져요.'),
    h('div', { class: 'field' }, h('span', { class: 'label' }, '내 색상'), colorPicker(color, (c) => { color = c; })),
    err,
    btn,
    );

    wrap.append(
      head(mode === 'join' ? '이름과 비밀번호를 정하면 가족 공간에 들어가요.' : '이름과 비밀번호를 정하고 시작해요.'),
      movedNote(),
      h('div', { class: 'segmented', role: 'tablist' },
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === 'create'), onclick: () => { mode = 'create'; draw(); } }, '새 가족 만들기'),
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === 'join'), onclick: () => { mode = 'join'; draw(); } }, '초대받았어요'),
      ),
      offlineBanner(),
      form,
      h('button', { class: 'text-btn center', type: 'button', onclick: () => { mode = 'login'; draw(); } }, '이미 가족이에요? 로그인'),
    );
  };
  if (state.movedAway) mode = 'login';
  draw();
  return wrap;
}

// ── 앱 셸 ─────────────────────────────────────────────
function shellView() {
  const { path } = parseRoute();
  const tab = ['today', 'calendar', 'family'].includes(path) ? path : 'today';
  const tabs = [
    ['today', '오늘', 'M12 3v2M12 19v2M3 12h2M19 12h2M6 6l1.4 1.4M16.6 16.6 18 18M6 18l1.4-1.4M16.6 7.4 18 6M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'],
    ['calendar', '달력', 'M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7Zm0 3h16M8 3v4M16 3v4'],
    ['family', '가족', 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-6 9c0-3 2.7-5 6-5s6 2 6 5M16 11a2.5 2.5 0 1 0 0-5M17 15c2.4.3 4 2 4 5'],
  ];
  const icon = (d) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    svg.append(p);
    return svg;
  };
  const nav = (cls) => h('nav', { class: cls, 'aria-label': '주요 메뉴' },
    tabs.map(([id, label, d]) => h('a', { href: `#/${id}`, class: 'tab', 'aria-current': id === tab ? 'page' : null }, icon(d), h('span', null, label))));

  const main = h('main', { class: 'page', id: 'main' });
  if (tab === 'today') main.append(todayView());
  else if (tab === 'calendar') main.append(calendarView());
  else main.append(familyView());

  return h('div', { class: 'shell' },
    h('header', { class: 'topbar' },
      h('div', { class: 'topbar-inner' },
        h('span', { class: 'family-name' }, state.family.name),
        nav('topnav'),
        saveStatusEl(),
      ),
    ),
    offlineBanner(),
    main,
    nav('tabbar'),
  );
}

function monthGate(ym) {
  if (ensureMonth(ym)) return null;
  if (state.monthError && state.monthLoading === null) {
    return h('div', { class: 'empty' },
      h('p', null, state.monthError),
      h('button', { class: 'btn secondary', type: 'button', onclick: () => { state.monthError = null; state.lastFailedMonth = null; loadMonth(ym); render(); } }, '다시 불러오기'));
  }
  return h('div', { class: 'empty', 'aria-busy': 'true' }, h('p', null, '기록을 불러오는 중…'));
}

// ── 오늘 ──────────────────────────────────────────────
function todayView() {
  const { params } = parseRoute();
  const today = D.todayISO();
  const day = D.isISODate(params.get('d') || '') ? params.get('d') : today;
  const isFuture = day > today;
  const rel = D.relativeLabel(day);

  const head = h('div', { class: 'page-head' },
    h('p', { class: 'eyebrow' }, rel || D.parseISO(day).getFullYear() + '년'),
    h('div', { class: 'date-row' },
      h('h1', { class: 'title' }, D.fmtLong(day)),
      h('div', { class: 'date-nav' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': '전날', onclick: () => go('today', { d: D.addDays(day, -1) }) }, '‹'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': '다음날', onclick: () => go('today', { d: D.addDays(day, 1) }) }, '›'),
      ),
    ),
    day !== today ? h('button', { class: 'text-btn', type: 'button', onclick: () => go('today') }, '오늘로 돌아가기') : null,
  );

  const gate = monthGate(D.monthOf(day));
  if (gate) return h('div', null, head, gate);

  const checkHabits = state.habits.filter((x) => x.kind !== 'exercise');
  const ex = exerciseHabit();
  ensureStreaks(day);

  return h('div', null,
    head,
    !isFuture ? summaryCard(day) : null,
    !isFuture ? familyCheer(day) : null,
    state.mustChangePw ? h('div', { class: 'note warn pw-reminder', role: 'status' },
      h('p', null, `관리자가 ${state.pwResetAt ? D.fmtShort(D.toISO(new Date(state.pwResetAt))) + '에 ' : ''}내 비밀번호를 초기화했어요. 새 비밀번호를 정해 주세요. 본인이 부탁한 게 아니라면 관리자에게 물어보세요.`),
      h('button', { class: 'btn small primary', type: 'button', disabled: !state.online, onclick: passwordSheet }, '새 비밀번호 정하기'),
    ) : !state.hasPassword ? h('div', { class: 'note warn pw-reminder' },
      h('p', null, '비밀번호를 정해 두면 휴대폰을 바꿔도 이름과 비밀번호로 내 기록에 다시 들어올 수 있어요.'),
      h('button', { class: 'btn small primary', type: 'button', disabled: !state.online, onclick: passwordSheet }, '비밀번호 정하기'),
    ) : null,
    h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, '기록'),
      isFuture ? h('p', { class: 'hint' }, '아직 오지 않은 날은 기록할 수 없어요.') : null,
      h('div', { class: 'group' },
        state.habits.map((habit) => (habit.kind === 'exercise' ? exerciseRow(habit, day, isFuture) : checkRow(habit, day, isFuture))),
      ),
      !ex && !checkHabits.length ? h('p', { class: 'empty' }, '항목이 없어요. 가족 탭에서 추가할 수 있어요.') : null,
    ),
    messageSection(day, isFuture),
  );
}

// 그날 누가 어떤 항목을 했는지(구성원 id 집합)
function doneMembers(habit, day) {
  if (habit.kind === 'exercise') return new Set(state.data.workouts.filter((w) => w.day === day).map((w) => w.member_id));
  return new Set(state.data.checks.filter((c) => c.day === day && c.habit_id === habit.id).map((c) => c.member_id));
}

function summaryCard(day) {
  const total = state.habits.length;
  if (!total) return null;
  const mine = state.habits.filter((x) => doneMembers(x, day).has(state.me.id)).length;
  const when = day === D.todayISO() ? '오늘' : '이날';
  const text = mine === total
    ? [`${when} 할 일을 모두 했어요 `, h('span', { 'aria-hidden': 'true' }, '👏')]
    : [`${when} 나는 ${total}개 중 `, h('strong', null, `${mine}개`), ' 했어요'];
  return h('div', { class: 'group summary', style: { '--c': state.me.color } },
    h('p', { class: 'summary-text' }, text),
    h('div', { class: 'progress', role: 'progressbar', 'aria-label': '내 진행률', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(mine) },
      h('div', { class: 'progress-bar', style: { width: `${Math.round((mine / total) * 100)}%` } })),
  );
}

// 가족 모두(2명 이상) 해낸 항목이 있으면 축하
function familyCheer(day) {
  if (state.members.length < 2) return null;
  const all = state.habits.filter((x) => { const done = doneMembers(x, day); return state.members.every((m) => done.has(m.id)); });
  if (!all.length) return null;
  const when = day === D.todayISO() ? '오늘' : '이날';
  return h('p', { class: 'cheer', role: 'status' },
    h('span', { class: 'cheer-emoji', 'aria-hidden': 'true' }, '🎉'),
    `${when} 우리 가족 모두 ${all.map((x) => x.name).join('·')} 완료!`);
}

function messageSection(day, isFuture) {
  const list = state.data.messages.filter((x) => x.day === day).sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
  return h('section', { class: 'section' },
    h('div', { class: 'section-head' },
      h('h2', { class: 'section-title' }, '가족에게 한마디'),
      !isFuture ? h('button', { class: 'text-btn', type: 'button', disabled: !state.online, onclick: () => messageSheet(null, day) }, '남기기') : null,
    ),
    h('div', { class: 'group msg-group' },
      list.length
        ? h('ul', { class: 'entries' }, list.map((x) => messageItem(x)))
        : h('div', { class: 'msg-empty' },
          h('p', null, isFuture ? '아직 오지 않은 날이에요.' : '아직 남긴 말이 없어요. 오늘 가족에게 하고 싶은 말을 남겨 보세요.'),
          !isFuture ? h('button', { class: 'btn secondary', type: 'button', disabled: !state.online, onclick: () => messageSheet(null, day) }, '한마디 남기기') : null,
        ),
    ),
  );
}

const timeOf = (iso) => new Date(iso).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

function messageItem(x, { editable = true } = {}) {
  const m = memberById(x.member_id);
  const mine = x.member_id === state.me.id;
  const content = [
    h('span', { class: 'entry-bar', style: { '--c': m?.color || '#999' }, 'aria-hidden': 'true' }),
    h('div', { class: 'entry-text' },
      h('div', { class: 'entry-title' }, h('strong', null, m?.display_name || '(나간 구성원)'), h('span', { class: 'entry-meta' }, ` · ${timeOf(x.created_at)}`)),
      h('p', { class: 'msg-body' }, x.body),
    ),
  ];
  if (mine && editable) {
    return h('li', null, h('button', { class: 'entry mine', type: 'button', disabled: !state.online, onclick: () => messageSheet(x, x.day), 'aria-label': '내 한마디 수정' }, content, h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')));
  }
  return h('li', null, h('div', { class: 'entry' }, content));
}

function messageSheet(existing, day) {
  const MAX = 300;
  const body = h('textarea', { rows: '4', maxlength: String(MAX), placeholder: '예: 오늘 저녁은 다 같이 먹어요!' });
  body.value = existing?.body || '';
  const count = h('p', { class: 'hint counter', 'aria-live': 'polite' }, `${body.value.length}/${MAX}`);
  const err = h('p', { class: 'form-error', role: 'alert' });
  body.addEventListener('input', () => { count.textContent = `${body.value.length}/${MAX}`; err.textContent = ''; });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, existing ? '저장' : '남기기');
  const form = h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const text = body.value.trim();
      if (!text) { err.textContent = '남길 말을 적어 주세요.'; body.focus(); return; }
      busy(btn, true, '저장 중…');
      try {
        const row = existing ? { body: text } : { family_id: state.family.id, member_id: state.me.id, day, body: text };
        const saved = await saving(() => api.saveMessage(row, existing?.id), { success: existing ? '저장했어요.' : '가족에게 남겼어요.' });
        state.data.messages = state.data.messages.filter((x) => x.id !== saved.id);
        if (D.monthOf(saved.day) === state.loadedMonth) state.data.messages.push(saved);
        sheet.close();
        render();
      } catch (ex) {
        err.textContent = friendlyError(ex);
        busy(btn, false);
      }
    },
  },
  h('p', { class: 'hint' }, `${D.fmtShort(day)}에 남기는 말이에요. 가족 모두에게 보이고, 고치거나 지우는 건 나만 할 수 있어요.`),
  field('한마디', body),
  count,
  err,
  btn,
  existing ? h('button', {
    class: 'btn danger-text wide', type: 'button',
    onclick: async () => {
      const ok = await confirmSheet({ title: '한마디 삭제', message: '이 한마디를 삭제할까요?', confirm: '삭제', danger: true });
      if (!ok) return;
      try {
        await saving(() => api.deleteMessage(existing.id), { success: '삭제했어요.' });
        state.data.messages = state.data.messages.filter((x) => x.id !== existing.id);
        sheet.close();
        render();
      } catch { /* 토스트 */ }
    },
  }, '이 한마디 삭제') : null,
  );
  const sheet = openSheet(existing ? '한마디 수정' : '가족에게 한마디', form);
}

function whoChips(doneIds, habit = null, day = null) {
  return h('div', { class: 'who' },
    state.members.map((m) => {
      const done = doneIds.has(m.id);
      const s = habit && done && m.id !== state.me.id ? streakOf(m.id, habit.id, day) : null;
      return h('span', { class: `who-chip ${done ? 'done' : ''}`, style: { '--c': m.color } },
        swatch(m.color, done ? 'filled' : 'outline'),
        m.display_name,
        s && s.streak >= 2 ? h('span', { class: 'who-streak', title: `${s.streak}일 연속` }, h('span', { 'aria-hidden': 'true' }, '🔥'), s.streak) : null,
        h('span', { class: 'sr-only' }, done ? (s && s.streak >= 2 ? ` 완료, ${s.streak}일 연속` : ' 완료') : ' 아직'));
    }),
  );
}

function checkRow(habit, day, isFuture) {
  const dayChecks = state.data.checks.filter((c) => c.habit_id === habit.id && c.day === day);
  const doneIds = new Set(dayChecks.map((c) => c.member_id));
  const mine = dayChecks.find((c) => c.member_id === state.me.id);
  const key = `${habit.id}:${day}`;
  const pending = state.pending.has(key);
  const btn = h('button', {
    class: `check-btn ${mine ? 'on' : ''} ${pending ? 'pending' : ''} ${mine && state.justChecked === key ? 'just-on' : ''}`,
    type: 'button',
    style: { '--c': state.me.color },
    'aria-pressed': String(Boolean(mine)),
    'aria-label': `${habit.name} ${mine ? '완료 취소' : '완료로 표시'}`,
    disabled: isFuture || pending || !state.online,
    onclick: () => toggleCheck(habit, day, mine),
  });
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';
  return h('div', { class: 'row habit-row' },
    h('div', { class: 'habit-main' },
      h('div', { class: 'habit-name' }, habitIcon(habit), habit.name, streakBadge(habit, day)),
      whoChips(doneIds, habit, day),
    ),
    btn,
  );
}

// 항목 아이콘(무채색). 구성원 색이 필요한 곳은 style color로 덮어씁니다.
function habitIcon(habit, cls = 'icon habit-icon') {
  return iconSvg(iconKeyOf(habit), { cls });
}

async function toggleCheck(habit, day, mine) {
  const key = `${habit.id}:${day}`;
  state.pending.add(key);
  render();
  try {
    await saving(async () => {
      if (mine) {
        await api.deleteCheck(mine.id);
        state.data.checks = state.data.checks.filter((c) => c.id !== mine.id);
      } else {
        const row = await api.addCheck({ family_id: state.family.id, habit_id: habit.id, member_id: state.me.id, day });
        state.data.checks.push(row);
        state.justChecked = key; // 방금 누른 버튼만 한 번 튀게
        setTimeout(() => { if (state.justChecked === key) state.justChecked = null; }, 600);
      }
    });
    invalidateStreaks();
  } catch (e) {
    if (e?.code === '23505') refreshSoon();
  } finally {
    state.pending.delete(key);
    render();
  }
}

function exerciseRow(habit, day, isFuture) {
  const list = state.data.workouts.filter((w) => w.day === day);
  const doneIds = new Set(list.map((w) => w.member_id));
  return h('div', { class: 'row habit-row column' },
    h('div', { class: 'habit-top' },
      h('div', { class: 'habit-main' },
        h('div', { class: 'habit-name' }, habitIcon(habit), habit.name, streakBadge(habit, day)),
        whoChips(doneIds, habit, day),
      ),
      h('button', {
        class: 'btn small primary', type: 'button', disabled: isFuture || !state.online,
        style: { '--c': state.me.color },
        onclick: () => workoutSheet(null, day),
      }, '기록하기'),
    ),
    list.length
      ? h('ul', { class: 'entries' }, list.map((w) => workoutItem(w)))
      : h('p', { class: 'hint' }, '아직 운동 기록이 없어요.'),
  );
}

function workoutMeta(w) {
  return [w.duration_min ? `${w.duration_min}분` : null, w.reps ? `${w.reps}회` : null].filter(Boolean).join(' · ');
}

function workoutItem(w, { editable = true } = {}) {
  const m = memberById(w.member_id);
  const mine = w.member_id === state.me.id;
  const meta = workoutMeta(w);
  const content = [
    h('span', { class: 'entry-bar', style: { '--c': m?.color || '#999' }, 'aria-hidden': 'true' }),
    h('div', { class: 'entry-text' },
      h('div', { class: 'entry-title' }, h('strong', null, m?.display_name || '(나간 구성원)'), ` · ${w.activity}`, meta ? h('span', { class: 'entry-meta' }, ` ${meta}`) : null),
      w.note ? h('p', { class: 'entry-note' }, w.note) : null,
    ),
  ];
  if (mine && editable) {
    return h('li', null, h('button', { class: 'entry mine', type: 'button', disabled: !state.online, onclick: () => workoutSheet(w, w.day), 'aria-label': `${w.activity} 기록 수정` }, content, h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')));
  }
  return h('li', null, h('div', { class: 'entry' }, content));
}

const ACTIVITY_SUGGESTIONS = ['걷기', '달리기', '자전거', '수영', '근력 운동', '스트레칭', '요가', '등산', '홈트레이닝', '줄넘기'];

function workoutSheet(existing, day) {
  const listId = 'activity-list';
  const date = h('input', { type: 'date', value: existing?.day || day, max: D.todayISO(), required: true });
  const activity = h('input', { type: 'text', maxlength: '30', list: listId, value: existing?.activity || '', placeholder: '예: 걷기', required: true });
  const recent = [...new Set(state.data.workouts.filter((w) => w.member_id === state.me.id).map((w) => w.activity))];
  const datalist = h('datalist', { id: listId }, [...new Set([...recent, ...ACTIVITY_SUGGESTIONS])].map((a) => h('option', { value: a })));
  const minutes = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '1440', value: existing?.duration_min ?? '', placeholder: '선택' });
  const reps = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '100000', value: existing?.reps ?? '', placeholder: '선택' });
  const note = h('textarea', { rows: '3', maxlength: '300', placeholder: '선택' });
  note.value = existing?.note || '';
  const err = h('p', { class: 'form-error', role: 'alert' });
  const saveBtn = h('button', { class: 'btn primary wide', type: 'submit' }, existing ? '저장' : '기록하기');

  const num = (input, min, max) => {
    if (input.value === '') return null;
    const n = Number(input.value);
    return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
  };

  const form = h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const row = {
        day: date.value,
        activity: activity.value.trim(),
        duration_min: num(minutes, 1, 1440),
        reps: num(reps, 1, 100000),
        note: note.value.trim() || null,
      };
      if (!D.isISODate(row.day)) { err.textContent = '날짜를 확인해 주세요.'; return; }
      if (row.day > D.todayISO()) { err.textContent = '아직 오지 않은 날은 기록할 수 없어요.'; return; }
      if (!row.activity) { err.textContent = '운동 종류를 적어 주세요.'; return; }
      if (Number.isNaN(row.duration_min)) { err.textContent = '운동 시간은 1~1440분 사이 정수로 적어 주세요.'; return; }
      if (Number.isNaN(row.reps)) { err.textContent = '횟수는 1 이상의 정수로 적어 주세요.'; return; }
      busy(saveBtn, true, '저장 중…');
      try {
        const saved = await saving(() => api.saveWorkout(existing ? row : { ...row, family_id: state.family.id, member_id: state.me.id }, existing?.id), { success: existing ? '수정했어요.' : '운동을 기록했어요.' });
        state.data.workouts = state.data.workouts.filter((w) => w.id !== saved.id);
        if (D.monthOf(saved.day) === state.loadedMonth) state.data.workouts.push(saved);
        invalidateStreaks();
        sheet.close();
        render();
      } catch (ex) { err.textContent = friendlyError(ex); busy(saveBtn, false); }
    },
  },
  field('날짜', date),
  field('운동 종류', activity), datalist,
  h('div', { class: 'two-col' }, field('시간(분)', minutes), field('횟수', reps)),
  field('메모', note),
  err,
  saveBtn,
  existing ? h('button', {
    class: 'btn danger-text wide', type: 'button',
    onclick: async () => {
      const ok = await confirmSheet({ title: '기록 삭제', message: `${D.fmtShort(existing.day)} ${existing.activity} 기록을 삭제할까요?`, confirm: '삭제', danger: true });
      if (!ok) return;
      try {
        await saving(() => api.deleteWorkout(existing.id), { success: '삭제했어요.' });
        state.data.workouts = state.data.workouts.filter((w) => w.id !== existing.id);
        invalidateStreaks();
        sheet.close();
        render();
      } catch { /* 토스트로 안내됨 */ }
    },
  }, '이 기록 삭제') : null,
  );
  const sheet = openSheet(existing ? '운동 기록 수정' : '운동 기록', form);
}

// ── 달력 ──────────────────────────────────────────────
function marksForDay(day) {
  const memberFilter = new Set(state.filter.members.filter((id) => memberById(id)));
  const habitFilter = state.filter.habit;
  const okMember = (id) => !memberFilter.size || memberFilter.has(id);
  const marks = [];
  for (const habit of state.habits) {
    if (habitFilter !== 'all' && habitFilter !== habit.id) continue;
    let ids;
    if (habit.kind === 'exercise') ids = new Set(state.data.workouts.filter((w) => w.day === day).map((w) => w.member_id));
    else ids = new Set(state.data.checks.filter((c) => c.day === day && c.habit_id === habit.id).map((c) => c.member_id));
    for (const m of state.members) {
      if (ids.has(m.id) && okMember(m.id)) marks.push({ habit, member: m });
    }
  }
  return marks;
}

function calendarView() {
  const { params } = parseRoute();
  const ym = D.isYM(params.get('m') || '') ? params.get('m') : D.monthOf(D.todayISO());
  const today = D.todayISO();

  const head = h('div', { class: 'page-head' },
    h('div', { class: 'date-row' },
      h('h1', { class: 'title' }, D.fmtMonth(ym)),
      h('div', { class: 'date-nav' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': '이전 달', onclick: () => go('calendar', { m: D.addMonths(ym, -1) }) }, '‹'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': '다음 달', onclick: () => go('calendar', { m: D.addMonths(ym, 1) }) }, '›'),
      ),
    ),
    ym !== D.monthOf(today) ? h('button', { class: 'text-btn', type: 'button', onclick: () => go('calendar') }, '이번 달로') : null,
  );

  // 필터
  const memberSel = new Set(state.filter.members);
  const filters = h('div', { class: 'filters' },
    h('div', { class: 'chip-row', role: 'group', 'aria-label': '구성원 필터' },
      h('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(!memberSel.size),
        onclick: () => { state.filter.members = []; saveFilter(); render(); },
      }, '모두'),
      state.members.map((m) => h('button', {
        class: 'chip', type: 'button', style: { '--c': m.color }, 'aria-pressed': String(memberSel.has(m.id)),
        onclick: () => {
          if (memberSel.has(m.id)) memberSel.delete(m.id); else memberSel.add(m.id);
          state.filter.members = [...memberSel];
          saveFilter();
          render();
        },
      }, swatch(m.color, 'filled'), m.display_name)),
    ),
    h('div', { class: 'chip-row', role: 'group', 'aria-label': '항목 필터' },
      h('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.filter.habit === 'all' || !habitById(state.filter.habit)), onclick: () => { state.filter.habit = 'all'; saveFilter(); render(); } }, '전체 항목'),
      state.habits.map((x) => h('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(state.filter.habit === x.id),
        onclick: () => { state.filter.habit = x.id; saveFilter(); render(); },
      }, habitIcon(x, 'icon chip-icon'), x.name)),
    ),
  );

  const gate = monthGate(ym);
  if (gate) return h('div', null, head, filters, gate);

  const [first] = D.monthRange(ym);
  const startDow = D.parseISO(first).getDay();
  const daysIn = Number(D.monthRange(ym)[1].slice(8));
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(h('div', { class: 'cal-cell blank', 'aria-hidden': 'true' }));
  let total = 0;
  for (let d = 1; d <= daysIn; d++) {
    const day = `${ym}-${D.pad(d)}`;
    const marks = marksForDay(day);
    total += marks.length;
    const msgCount = state.data.messages.filter((x) => x.day === day).length;
    const MAX_ICONS = 6; // 모바일 칸에 3개씩 두 줄
    const shown = marks.length > MAX_ICONS ? marks.slice(0, MAX_ICONS - 1) : marks;
    const dow = (startDow + d - 1) % 7;
    const summary = state.habits
      .map((x) => [x.name, marks.filter((mk) => mk.habit.id === x.id).map((mk) => mk.member.display_name)])
      .filter(([, who]) => who.length)
      .map(([nm, who]) => `${nm} ${who.join('·')}`);
    cells.push(h('button', {
      class: `cal-cell ${msgCount ? 'has-msg' : ''} ${day === today ? 'today' : ''} ${day > today ? 'future' : ''} ${dow === 0 ? 'sun' : ''}`,
      type: 'button',
      'aria-label': [D.fmtShort(day), ...(summary.length ? summary : ['기록 없음']), msgCount ? `한마디 ${msgCount}개` : null].filter(Boolean).join(', '),
      onclick: () => dayDetailSheet(day),
    },
    h('span', { class: 'cal-num' }, d),
    h('span', { class: 'cal-marks', 'aria-hidden': 'true' },
      shown.map((mk) => { const ic = habitIcon(mk.habit, 'icon cal-icon'); ic.style.color = mk.member.color; return ic; }),
      marks.length > shown.length ? h('span', { class: 'mark-more' }, `+${marks.length - shown.length}`) : null,
    ),
    ));
  }

  const legend = h('div', { class: 'legend', role: 'group', 'aria-label': '달력 보는 법' },
    h('div', { class: 'legend-row' },
      h('span', { class: 'legend-title' }, '아이콘'),
      state.habits.map((x) => h('span', { class: 'legend-item' }, habitIcon(x, 'icon legend-icon'), x.name)),
      h('span', { class: 'legend-item' }, h('span', { class: 'msg-dot-legend', 'aria-hidden': 'true' }), '한마디 있음'),
    ),
    h('div', { class: 'legend-row' },
      h('span', { class: 'legend-title' }, '색'),
      state.members.map((m) => h('span', { class: 'legend-item' }, swatch(m.color, 'filled'), m.display_name)),
    ),
    h('p', { class: 'legend-note' }, '날짜를 누르면 그날 누가 무엇을 했는지 볼 수 있어요.'),
  );

  return h('div', null,
    head,
    filters,
    h('div', { class: 'calendar' },
      h('div', { class: 'cal-head', 'aria-hidden': 'true' }, D.WEEKDAY_SHORT.map((w) => h('span', null, w))),
      h('div', { class: 'cal-grid' }, cells),
    ),
    legend,
    total === 0 ? h('p', { class: 'empty' }, state.filter.members.length || state.filter.habit !== 'all' ? '선택한 조건에 맞는 기록이 이 달에는 없어요.' : '이 달에는 아직 기록이 없어요.') : null,
  );
}

function dayDetailSheet(day) {
  const msgs = state.data.messages.filter((x) => x.day === day).sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
  const body = h('div', { class: 'detail' },
    h('section', { class: 'detail-block' },
      h('h3', null, '가족에게 한마디'),
      msgs.length ? h('ul', { class: 'entries' }, msgs.map((x) => messageItem(x, { editable: false }))) : h('p', { class: 'hint' }, '남긴 말 없음')),
    state.habits.map((habit) => {
      if (habit.kind === 'exercise') {
        const list = state.data.workouts.filter((w) => w.day === day);
        return h('section', { class: 'detail-block' },
          h('h3', null, habitIcon(habit), habit.name),
          list.length ? h('ul', { class: 'entries' }, list.map((w) => workoutItem(w, { editable: false }))) : h('p', { class: 'hint' }, '기록 없음'));
      }
      const done = new Set(state.data.checks.filter((c) => c.day === day && c.habit_id === habit.id).map((c) => c.member_id));
      return h('section', { class: 'detail-block' },
        h('h3', null, habitIcon(habit), habit.name),
        whoChips(done));
    }),
    day <= D.todayISO()
      ? h('button', { class: 'btn primary wide', type: 'button', onclick: () => { sheet.close(); go('today', { d: day }); } }, '이 날짜 기록하기')
      : null,
  );
  const sheet = openSheet(D.fmtLong(day), body);
}

// ── 가족 ──────────────────────────────────────────────
function realtimeStatus() {
  const text = {
    on: '다른 가족의 기록이 바로 반영돼요.',
    connecting: '실시간 연결 중이에요.',
    error: '실시간 연결이 안 돼요. 화면을 다시 열면 최신 기록을 불러와요.',
    off: '실시간 연결이 꺼져 있어요. 화면을 다시 열면 최신 기록을 불러와요.',
  }[state.realtime];
  return h('p', { id: 'realtime-status', class: `rt rt-${state.realtime}` }, h('span', { class: 'rt-dot', 'aria-hidden': 'true' }), text);
}

function familyView() {
  const owner = state.me.role === 'owner';
  const code = state.family.invite_code;

  const row = (label, value, onclick, opts = {}) => {
    const inner = [h('span', { class: 'row-label' }, label), value != null ? h('span', { class: 'row-value' }, value) : null, onclick ? h('span', { class: 'chev', 'aria-hidden': 'true' }, '›') : null];
    return onclick
      ? h('button', { class: `row link ${opts.danger ? 'danger' : ''}`, type: 'button', disabled: opts.needsOnline && !state.online, onclick }, inner)
      : h('div', { class: 'row' }, inner);
  };

  return h('div', null,
    h('div', { class: 'page-head' },
      h('p', { class: 'eyebrow' }, '가족 공간'),
      h('h1', { class: 'title' }, state.family.name),
      realtimeStatus(),
    ),

    h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, `구성원 ${state.members.length}명`),
      h('div', { class: 'group' },
        state.members.map((m) => {
          const isMe = m.id === state.me.id;
          const content = [
            swatch(m.color, 'filled big'),
            h('span', { class: 'row-label' }, m.display_name, isMe ? h('span', { class: 'tag' }, '나') : null, m.role === 'owner' ? h('span', { class: 'tag' }, '관리자') : null),
            h('span', { class: 'row-value' }, colorName(m.color)),
          ];
          if (isMe) return h('button', { class: 'row link', type: 'button', disabled: !state.online, onclick: profileSheet }, content, h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
          if (owner) return h('button', { class: 'row link', type: 'button', disabled: !state.online, onclick: () => memberSheet(m) }, content, h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
          return h('div', { class: 'row' }, content);
        }),
      ),
    ),

    h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, '가족 초대'),
      h('div', { class: 'group' },
        h('div', { class: 'invite' },
          h('p', { class: 'hint' }, '이 링크를 가족에게 보내 주세요. 링크를 열고 이름과 비밀번호를 정하면 이 공간에 참여해요.'),
          h('p', { class: 'invite-code', 'aria-label': `초대 코드 ${code.split('').join(' ')}` }, `${code.slice(0, 4)} ${code.slice(4)}`),
          h('div', { class: 'btn-row' },
            h('button', { class: 'btn secondary', type: 'button', onclick: () => copyText(inviteLink(code), '초대 링크를 복사했어요.') }, '링크 복사'),
            navigator.share ? h('button', {
              class: 'btn secondary', type: 'button',
              onclick: () => navigator.share({ title: '하루함께 초대', text: `"${state.family.name}" 가족 공간 초대 코드: ${code}`, url: inviteLink(code) }).catch(() => {}),
            }, '공유') : h('button', { class: 'btn secondary', type: 'button', onclick: () => copyText(code, '초대 코드를 복사했어요.') }, '코드 복사'),
          ),
        ),
        owner ? row('새 코드 만들기', null, async () => {
          const ok = await confirmSheet({ title: '새 초대 코드', message: '새 코드를 만들면 지금 코드와 링크는 더 이상 쓸 수 없어요. 이미 참여한 가족에게는 영향이 없어요.', confirm: '새로 만들기' });
          if (!ok) return;
          try {
            const next = await saving(() => api.regenerateInviteCode(), { success: '새 초대 코드를 만들었어요.' });
            state.family.invite_code = next;
            render();
          } catch { /* 토스트 */ }
        }, { needsOnline: true }) : null,
      ),
    ),

    h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, '항목'),
      h('div', { class: 'group' },
        state.habits.map((x) => row(h('span', { class: 'with-mark' }, habitIcon(x), x.name), x.kind === 'check' ? null : '기본', () => habitSheet(x), { needsOnline: true })),
        row('항목 추가', null, () => habitSheet(null), { needsOnline: true }),
      ),
      h('p', { class: 'hint pad' }, '물 마시기, 독서, 감사 일기처럼 가족이 함께 체크할 항목을 더할 수 있어요. 항목을 누르면 이름과 아이콘을 바꿀 수 있어요.'),
    ),

    !isStandalone() ? h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, '앱으로 설치'),
      h('div', { class: 'group' },
        state.installEvent
          ? row('홈 화면에 추가', null, async () => { state.installEvent.prompt(); await state.installEvent.userChoice.catch(() => {}); state.installEvent = null; render(); })
          : h('div', { class: 'row' }, h('span', { class: 'row-label small' },
            isIOS() ? 'Safari 아래쪽 공유 버튼을 누르고 "홈 화면에 추가"를 고르세요.' : '브라우저 메뉴에서 "홈 화면에 추가" 또는 "앱 설치"를 고르세요.')),
      ),
    ) : null,

    h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, '설정'),
      h('div', { class: 'group' },
        row('비밀번호', state.mustChangePw ? '새로 정해 주세요' : state.hasPassword ? '설정됨' : '아직 없음', passwordSheet, { needsOnline: true }),
        owner ? row('가족 이름 바꾸기', null, familyNameSheet, { needsOnline: true }) : null,
        row('가족 공간 나가기', null, leaveFlow, { danger: true, needsOnline: true }),
      ),
      h('p', { class: 'hint pad' }, state.hasPassword
        ? '이 기기는 나를 기억해서 매번 로그인할 필요가 없어요. 휴대폰을 바꾸면 시작 화면의 "이미 가족이에요? 로그인"에서 초대 코드, 이름, 비밀번호로 들어오세요.'
        : '비밀번호가 없으면 휴대폰을 바꾸거나 브라우저 데이터를 지웠을 때 내 기록으로 돌아올 수 없어요. 비밀번호를 정해 두세요.'),
    ),
  );
}

async function copyText(text, msg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(msg);
  } catch {
    toast(`복사하지 못했어요. 직접 적어 주세요: ${text}`, 'error');
  }
}

function passwordSheet() {
  const pw = passwordInput('new-password');
  const err = h('p', { class: 'form-error', role: 'alert' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, '저장');
  const sheet = openSheet(state.mustChangePw ? '새 비밀번호 정하기' : state.hasPassword ? '비밀번호 바꾸기' : '비밀번호 정하기', h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (pw.input.value.length < PW_MIN) { err.textContent = `비밀번호를 ${PW_MIN}자 이상 정해 주세요.`; return; }
      busy(btn, true, '저장 중…');
      try {
        await saving(() => api.setMyPassword(pw.input.value), { success: '비밀번호를 저장했어요.' });
        state.hasPassword = true;
        state.mustChangePw = false;
        state.pwResetAt = null;
        sheet.close();
        render();
      } catch (ex) { err.textContent = friendlyError(ex); busy(btn, false); }
    },
  },
  state.mustChangePw ? h('p', { class: 'note warn' }, '관리자가 비밀번호를 초기화했어요. 임시 비밀번호 대신 나만 아는 새 비밀번호를 정해 주세요.') : null,
  h('p', { class: 'sheet-text' }, `휴대폰을 바꾸면 초대 코드, 이름(${state.me.display_name}), 이 비밀번호로 다시 들어올 수 있어요. 가족에게도 알려 주지 마세요.`),
  pwField('새 비밀번호', pw, `${PW_MIN}자 이상. 숫자만 써도 돼요.`),
  err, btn));
}

function profileSheet() {
  let color = state.me.color;
  const name = h('input', { type: 'text', maxlength: '20', value: state.me.display_name });
  const takenBy = {};
  state.members.filter((m) => m.id !== state.me.id).forEach((m) => { takenBy[m.color.toLowerCase()] = m.display_name; });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, '저장');
  const sheet = openSheet('내 정보', h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) { err.textContent = '이름을 적어 주세요.'; return; }
      if (state.members.some((m) => m.id !== state.me.id && sameName(m.display_name, name.value))) { err.textContent = '가족 중에 같은 이름이 있어요. 다른 이름을 적어 주세요.'; return; }
      busy(btn, true, '저장 중…');
      try {
        const saved = await saving(() => api.updateMe(state.me.id, { display_name: name.value.trim(), color }), { success: '저장했어요.' });
        state.me = saved;
        state.members = state.members.map((m) => (m.id === saved.id ? saved : m));
        sheet.close();
        render();
      } catch (ex) { err.textContent = ex?.code === '23505' ? '가족 중에 같은 이름이 있어요. 다른 이름을 적어 주세요.' : friendlyError(ex); busy(btn, false); }
    },
  },
  field('내 이름', name),
  h('div', { class: 'field' }, h('span', { class: 'label' }, '내 색상'), colorPicker(color, (c) => { color = c; }, takenBy),
    h('p', { class: 'hint' }, '체크 표시, 운동 기록, 달력에 이 색이 쓰여요.')),
  err, btn));
}

function memberSheet(m) {
  const sheet = openSheet(m.display_name, h('div', { class: 'stack' },
    h('section', { class: 'stack member-block' },
      h('h3', { class: 'block-title' }, '비밀번호 초기화'),
      h('p', { class: 'sheet-text' }, `${m.display_name}님이 비밀번호를 잊었고 예전 휴대폰도 없을 때 써요. 6자리 임시 비밀번호가 만들어지고, ${m.display_name}님은 그 번호로 들어와 새 비밀번호를 정하게 돼요.`),
      h('button', {
        class: 'btn secondary wide', type: 'button', disabled: !state.online,
        onclick: async () => {
          const ok = await confirmSheet({
            title: '비밀번호 초기화',
            message: `${m.display_name}님의 지금 비밀번호는 더 이상 쓸 수 없게 돼요. ${m.display_name}님 화면에도 "관리자가 비밀번호를 초기화했어요"라고 표시돼요. 초기화할까요?`,
            confirm: '초기화',
          });
          if (!ok) return;
          try {
            const code = await saving(() => api.adminResetPassword(m.id));
            sheet.close();
            tempPasswordSheet(m, code);
          } catch { /* 토스트 */ }
        },
      }, '비밀번호 초기화'),
    ),
    h('section', { class: 'stack member-block' },
      h('h3', { class: 'block-title' }, '내보내기'),
      h('p', { class: 'sheet-text' }, `${m.display_name}님을 가족 공간에서 내보내면 그동안의 기록도 함께 삭제돼요.`),
      h('button', {
        class: 'btn danger wide', type: 'button',
        onclick: async () => {
          const ok = await confirmSheet({ title: '구성원 내보내기', message: `${m.display_name}님과 기록을 삭제할까요? 되돌릴 수 없어요.`, confirm: '내보내기', danger: true });
          if (!ok) return;
          try {
            await saving(() => api.removeMember(m.id), { success: '내보냈어요.' });
            sheet.close();
            refreshSoon(true);
          } catch { /* 토스트 */ }
        },
      }, '가족 공간에서 내보내기'),
    ),
  ));
}

function tempPasswordSheet(m, code) {
  const sheet = openSheet('임시 비밀번호', h('div', { class: 'stack' },
    h('p', { class: 'sheet-text' }, `${m.display_name}님에게 이 번호를 직접 알려 주세요.`),
    h('p', { class: 'invite-code temp-code', 'aria-label': `임시 비밀번호 ${code.split('').join(' ')}` }, code),
    h('button', { class: 'btn secondary wide', type: 'button', onclick: () => copyText(code, '임시 비밀번호를 복사했어요.') }, '복사'),
    h('ol', { class: 'steps' },
      h('li', null, `${m.display_name}님이 새 휴대폰에서 앱을 열고 "이미 가족이에요? 로그인"을 눌러요.`),
      h('li', null, `초대 코드, 이름(${m.display_name}), 이 임시 비밀번호를 넣어요.`),
      h('li', null, '들어오면 바로 새 비밀번호를 정하게 돼요.'),
    ),
    h('p', { class: 'note warn' }, '24시간 안에만 쓸 수 있어요. 이 창을 닫으면 번호를 다시 볼 수 없으니, 잊었다면 한 번 더 초기화하면 돼요.'),
    h('button', { class: 'btn primary wide', type: 'button', onclick: () => sheet.close() }, '알려 줬어요'),
  ));
}

function iconPicker(selected, onChange) {
  const group = `icon-${Math.random().toString(36).slice(2, 7)}`;
  const inputs = {};
  const wrap = h('div', { class: 'icon-picker', role: 'radiogroup', 'aria-label': '아이콘' },
    ICON_KEYS.map((key) => {
      const input = h('input', { type: 'radio', name: group, value: key, checked: key === selected, onchange: () => onChange(key, true) });
      inputs[key] = input;
      return h('label', { class: 'icon-opt' }, input, iconSvg(key, { cls: 'icon icon-opt-svg' }), h('span', { class: 'icon-opt-name' }, ICONS[key].label));
    }),
  );
  wrap.select = (key) => { if (inputs[key]) inputs[key].checked = true; };
  return wrap;
}

function habitSheet(habit) {
  const isDefault = habit && habit.kind !== 'check';
  let icon = habit ? iconKeyOf(habit) : 'check';
  let iconTouched = Boolean(habit);
  const name = h('input', { type: 'text', maxlength: '20', value: habit?.name || '', placeholder: '예: 물 마시기' });
  const picker = iconPicker(icon, (key, byUser) => { icon = key; if (byUser) iconTouched = true; });
  name.addEventListener('input', () => {
    if (iconTouched) return;
    const hint = suggestIcon(name.value);
    if (hint) { icon = hint; picker.select(hint); }
  });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, habit ? '저장' : '추가');
  const sheet = openSheet(habit ? '항목 수정' : '항목 추가', h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      const nm = name.value.trim();
      if (!nm) { err.textContent = '항목 이름을 적어 주세요.'; return; }
      if (state.habits.some((x) => x.name === nm && x.id !== habit?.id)) { err.textContent = '같은 이름의 항목이 있어요.'; return; }
      busy(btn, true, '저장 중…');
      try {
        if (habit) {
          const saved = await saving(() => api.updateHabit(habit.id, { name: nm, icon }), { success: '저장했어요.' });
          state.habits = state.habits.map((x) => (x.id === saved.id ? saved : x));
        } else {
          const order = Math.max(10, ...state.habits.map((x) => x.sort_order)) + 1;
          const saved = await saving(() => api.addHabit(state.family.id, nm, order, icon), { success: '항목을 추가했어요.' });
          state.habits.push(saved);
        }
        sheet.close();
        render();
      } catch (ex) { err.textContent = friendlyError(ex); busy(btn, false); }
    },
  },
  field('이름', name),
  h('div', { class: 'field' }, h('span', { class: 'label' }, '아이콘'), picker,
    h('p', { class: 'hint' }, '달력과 항목 화면에 이 아이콘이 구성원 색으로 표시돼요.')),
  isDefault ? h('p', { class: 'hint' }, '기본 항목은 지울 수 없고, 이름과 아이콘만 바꿀 수 있어요.') : null,
  err, btn,
  habit && habit.kind === 'check' ? h('button', {
    class: 'btn danger-text wide', type: 'button',
    onclick: async () => {
      const ok = await confirmSheet({ title: '항목 삭제', message: `"${habit.name}" 항목과 이 항목의 모든 가족 기록이 삭제돼요. 되돌릴 수 없어요.`, confirm: '삭제', danger: true });
      if (!ok) return;
      try {
        await saving(() => api.deleteHabit(habit.id), { success: '삭제했어요.' });
        state.habits = state.habits.filter((x) => x.id !== habit.id);
        state.data.checks = state.data.checks.filter((c) => c.habit_id !== habit.id);
        if (state.filter.habit === habit.id) { state.filter.habit = 'all'; saveFilter(); }
        sheet.close();
        render();
      } catch { /* 토스트 */ }
    },
  }, '이 항목 삭제') : null,
  ));
}

function familyNameSheet() {
  const name = h('input', { type: 'text', maxlength: '40', value: state.family.name });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, '저장');
  const err = h('p', { class: 'form-error', role: 'alert' });
  const sheet = openSheet('가족 공간 이름', h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) { err.textContent = '이름을 적어 주세요.'; return; }
      busy(btn, true);
      try {
        state.family = await saving(() => api.renameFamily(state.family.id, name.value.trim()), { success: '저장했어요.' });
        sheet.close();
        render();
      } catch (ex) { err.textContent = friendlyError(ex); busy(btn, false); }
    },
  }, field('이름', name), err, btn));
}

async function leaveFlow() {
  const owner = state.me.role === 'owner';
  const alone = state.members.length === 1;
  const message = alone
    ? '마지막 구성원이에요. 나가면 가족 공간과 모든 기록이 삭제돼요.'
    : `나가면 내 기록이 모두 삭제돼요.${owner ? ' 관리자 역할은 가장 먼저 참여한 구성원에게 넘어가요.' : ''}`;
  const ok = await confirmSheet({ title: '가족 공간 나가기', message, confirm: '나가기', danger: true });
  if (!ok) return;
  try {
    await saving(() => api.leaveFamily());
    resetFamily();
    render();
    toast('가족 공간에서 나왔어요.');
  } catch { /* 토스트 */ }
}

// ── 서비스 워커 ───────────────────────────────────────
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW 등록 실패', e)));
}

boot();
