import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import * as api from './api.js';
import * as D from './dates.js';
import { BOOKS, findBook, formatRef } from './bible-books.js';
import { COLORS, colorName } from './colors.js';
import { parseCSV, validateVerseRows, CSV_HEADER } from './csv.js';
import {
  h, clear, toast, saving, saveStatusEl, closeAllSheets, friendlyError, openSheet, confirmSheet, field, busy,
} from './ui.js';

const configured = Boolean(SUPABASE_URL && SUPABASE_KEY);
const INVITE_KEY = 'haru.pendingInvite';
const VERSE_PREF_KEY = 'haru.versePrefs';
const FILTER_KEY = 'haru.calendarFilter';

const state = {
  phase: 'loading',        // loading | ready
  bootError: null,
  session: null,
  recovery: false,
  me: null,
  family: null,
  members: [],
  habits: [],
  data: { checks: [], workouts: [], verses: [] },
  loadedMonth: null,
  monthLoading: null,
  monthError: null,
  channel: null,
  realtime: 'off',         // off | connecting | on | error
  online: navigator.onLine,
  installEvent: null,
  pending: new Set(),      // 저장 중인 체크 버튼 키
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
const shapeOf = (kind) => ({ bible: 'circle', exercise: 'square' }[kind] || 'ring');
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
  const sp = new URLSearchParams(location.search);
  // 비밀번호 재설정 메일 링크로 들어온 경우 (PKCE 흐름에서는 PASSWORD_RECOVERY 이벤트가 오지 않을 수 있음)
  if (sp.get('reset') === '1' && sp.has('code')) state.recovery = true;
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
    auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  api.setClient(sb);

  sb.auth.onAuthStateChange((event, session) => {
    const prevUid = state.session?.user?.id;
    state.session = session;
    // supabase-js 안내에 따라 콜백 안에서 다른 호출을 기다리지 않고 다음 틱으로 넘깁니다.
    if (event === 'PASSWORD_RECOVERY') { state.recovery = true; state.phase = 'ready'; setTimeout(render); return; }
    if (!session) { setTimeout(() => { resetFamily(); state.phase = 'ready'; render(); }); return; }
    if (event === 'INITIAL_SESSION' || session.user.id !== prevUid) setTimeout(afterLogin);
  });

  // 인증 메일 링크(?code=…)를 처리한 뒤 주소창 정리
  if (new URLSearchParams(location.search).has('code') || new URLSearchParams(location.search).has('error')) {
    const err = new URLSearchParams(location.search).get('error_description');
    if (err) setTimeout(() => toast('링크가 만료되었거나 이미 사용되었어요. 다시 로그인해 주세요.', 'error'), 300);
    setTimeout(() => history.replaceState(null, '', `${location.pathname}${location.hash || '#/today'}`), 1500);
  }
}

function resetFamily() {
  if (state.channel) { api.client().removeChannel(state.channel); state.channel = null; }
  Object.assign(state, {
    me: null, family: null, members: [], habits: [], data: { checks: [], workouts: [], verses: [] },
    loadedMonth: null, monthLoading: null, monthError: null, realtime: 'off',
  });
}

async function afterLogin() {
  if (state.recovery) { state.phase = 'ready'; render(); return; }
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
  if (!base.me) { resetFamily(); return; }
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
  for (const table of ['checks', 'workouts', 'verses', 'habits', 'members']) {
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
  if (state.recovery) return root.append(recoveryView());
  if (!state.session) return root.append(authView());
  if (state.bootError) return root.append(retryView(state.bootError));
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
    h('p', { class: 'lead' }, '가족 정보를 불러오지 못했어요.'),
    h('p', { class: 'muted' }, message),
    h('div', { class: 'btn-col' },
      h('button', { class: 'btn primary', type: 'button', onclick: afterLogin }, '다시 시도'),
      h('button', { class: 'btn plain', type: 'button', onclick: () => api.signOut().catch(() => {}) }, '로그아웃'),
    ),
  );
}

// ── 로그인 / 가입 ─────────────────────────────────────
function authView() {
  let mode = 'login';
  const wrap = h('main', { class: 'center-page auth' });
  const pending = storage.get(INVITE_KEY);

  const draw = () => {
    clear(wrap);
    const email = h('input', { type: 'email', autocomplete: 'email', required: true, inputmode: 'email', placeholder: 'name@example.com' });
    const pw = h('input', { type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password', required: true, minlength: '8' });
    const pw2 = mode === 'signup' ? h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: '8' }) : null;
    const submit = h('button', { class: 'btn primary wide', type: 'submit' }, mode === 'login' ? '로그인' : '가입하기');
    const err = h('p', { class: 'form-error', role: 'alert' });

    const form = h('form', {
      class: 'stack',
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        const em = email.value.trim();
        if (!/^\S+@\S+\.\S+$/.test(em)) { err.textContent = '이메일 주소를 확인해 주세요.'; return; }
        if (pw.value.length < 8) { err.textContent = '비밀번호는 8자 이상이어야 해요.'; return; }
        if (pw2 && pw.value !== pw2.value) { err.textContent = '비밀번호가 서로 달라요.'; return; }
        busy(submit, true, mode === 'login' ? '로그인 중…' : '가입 중…');
        try {
          if (mode === 'login') {
            await api.signIn(em, pw.value);
          } else {
            const data = await api.signUp(em, pw.value);
            if (!data.session) {
              clear(wrap).append(
                h('h1', { class: 'title' }, '메일을 확인해 주세요'),
                h('p', { class: 'lead' }, `${em}로 인증 메일을 보냈어요.`),
                h('p', { class: 'muted' }, '메일의 링크를 누르면 가입이 완료돼요. 메일이 보이지 않으면 스팸함도 확인해 주세요.'),
                h('button', { class: 'btn secondary', type: 'button', onclick: () => { mode = 'login'; draw(); } }, '로그인 화면으로'),
              );
              return;
            }
          }
        } catch (ex) {
          err.textContent = friendlyError(ex);
          busy(submit, false);
        }
      },
    },
    field('이메일', email),
    field('비밀번호', pw, mode === 'signup' ? '8자 이상' : null),
    pw2 ? field('비밀번호 확인', pw2) : null,
    err,
    submit,
    );

    wrap.append(
      h('div', { class: 'auth-head' },
        h('div', { class: 'app-mark', 'aria-hidden': 'true' }),
        h('h1', { class: 'title' }, '하루함께'),
        h('p', { class: 'lead' }, '가족이 함께 쓰는 하루 기록'),
      ),
      pending ? h('p', { class: 'note' }, `초대 코드 ${pending}가 저장되어 있어요. 로그인하거나 가입하면 바로 참여할 수 있어요.`) : null,
      h('div', { class: 'segmented', role: 'tablist' },
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === 'login'), onclick: () => { mode = 'login'; draw(); } }, '로그인'),
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === 'signup'), onclick: () => { mode = 'signup'; draw(); } }, '회원가입'),
      ),
      offlineBanner(),
      form,
      mode === 'login' ? h('button', { class: 'text-btn center', type: 'button', onclick: () => resetPasswordSheet(email.value) }, '비밀번호를 잊었어요') : null,
    );
  };
  draw();
  return wrap;
}

function resetPasswordSheet(prefill) {
  const email = h('input', { type: 'email', autocomplete: 'email', value: prefill || '' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, '재설정 메일 보내기');
  const err = h('p', { class: 'form-error', role: 'alert' });
  const sheet = openSheet('비밀번호 재설정', h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!/^\S+@\S+\.\S+$/.test(email.value.trim())) { err.textContent = '이메일 주소를 확인해 주세요.'; return; }
      busy(btn, true, '보내는 중…');
      try {
        await api.sendPasswordReset(email.value.trim());
        sheet.close();
        toast('메일을 보냈어요. 메일의 링크를 눌러 새 비밀번호를 정해 주세요.');
      } catch (ex) { err.textContent = friendlyError(ex); busy(btn, false); }
    },
  }, field('가입한 이메일', email), err, btn));
}

function recoveryView() {
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: '8' });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: '8' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, '비밀번호 변경');
  return h('main', { class: 'center-page' },
    h('h1', { class: 'title' }, '새 비밀번호'),
    h('form', {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        if (pw.value.length < 8) { err.textContent = '비밀번호는 8자 이상이어야 해요.'; return; }
        if (pw.value !== pw2.value) { err.textContent = '비밀번호가 서로 달라요.'; return; }
        busy(btn, true, '변경 중…');
        try {
          await api.updatePassword(pw.value);
          state.recovery = false;
          toast('비밀번호를 바꿨어요.');
          afterLogin();
        } catch (ex) { err.textContent = friendlyError(ex); busy(btn, false); }
      },
    }, field('새 비밀번호', pw, '8자 이상'), field('새 비밀번호 확인', pw2), err, btn),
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

function onboardingView() {
  const pending = storage.get(INVITE_KEY);
  let mode = pending ? 'join' : 'create';
  let color = COLORS[0].hex;
  const wrap = h('main', { class: 'center-page' });

  const draw = () => {
    clear(wrap);
    const err = h('p', { class: 'form-error', role: 'alert' });
    const myName = h('input', { type: 'text', maxlength: '20', placeholder: '예: 엄마, 지민', autocomplete: 'nickname' });
    const famName = h('input', { type: 'text', maxlength: '40', placeholder: '예: 우리집' });
    const code = h('input', { type: 'text', maxlength: '9', placeholder: '8자리 코드', autocapitalize: 'characters', autocomplete: 'off', value: pending || '', class: 'code-input' });
    const btn = h('button', { class: 'btn primary wide', type: 'submit' }, mode === 'create' ? '가족 공간 만들기' : '참여하기');

    const form = h('form', {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        const nm = myName.value.trim();
        if (!nm) { err.textContent = '가족이 부를 내 이름을 적어 주세요.'; return; }
        if (mode === 'create' && !famName.value.trim()) { err.textContent = '가족 공간 이름을 적어 주세요.'; return; }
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
              }[res.error] || '참여하지 못했어요.';
              busy(btn, false);
              return;
            }
          }
          storage.del(INVITE_KEY);
          await afterLogin();
          toast(mode === 'create' ? '가족 공간을 만들었어요. 가족 탭에서 초대할 수 있어요.' : '가족 공간에 참여했어요.');
        } catch (ex) {
          err.textContent = friendlyError(ex);
          busy(btn, false);
        }
      },
    },
    mode === 'create' ? field('가족 공간 이름', famName) : field('초대 코드', code, '가족에게 받은 링크로 들어오면 자동으로 채워져요.'),
    field('내 이름', myName, '가족에게 보이는 이름이에요.'),
    h('div', { class: 'field' }, h('span', { class: 'label' }, '내 색상'), colorPicker(color, (c) => { color = c; })),
    err,
    btn,
    );

    wrap.append(
      h('h1', { class: 'title' }, '가족 공간 연결'),
      h('p', { class: 'lead' }, '가족마다 따로 된 공간에 기록이 저장돼요.'),
      h('div', { class: 'segmented', role: 'tablist' },
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === 'create'), onclick: () => { mode = 'create'; draw(); } }, '새로 만들기'),
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === 'join'), onclick: () => { mode = 'join'; draw(); } }, '초대 코드로 참여'),
      ),
      offlineBanner(),
      form,
      h('button', { class: 'text-btn center', type: 'button', onclick: () => api.signOut().catch(() => {}) }, `${state.session.user.email} 로그아웃`),
    );
  };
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

  const verse = state.data.verses.find((v) => v.day === day);
  const checkHabits = state.habits.filter((x) => x.kind !== 'exercise');
  const ex = exerciseHabit();

  return h('div', null,
    head,
    verseSection(verse, day),
    h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, '기록'),
      isFuture ? h('p', { class: 'hint' }, '아직 오지 않은 날은 기록할 수 없어요.') : null,
      h('div', { class: 'group' },
        state.habits.map((habit) => (habit.kind === 'exercise' ? exerciseRow(habit, day, isFuture) : checkRow(habit, day, isFuture))),
      ),
      !ex && !checkHabits.length ? h('p', { class: 'empty' }, '항목이 없어요. 가족 탭에서 추가할 수 있어요.') : null,
    ),
  );
}

function verseSection(verse, day) {
  if (!verse) {
    return h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, '오늘의 말씀'),
      h('div', { class: 'verse empty-verse' },
        h('p', null, '이 날짜에 등록된 말씀이 없어요.'),
        h('p', { class: 'hint' }, '가족 누구나 구절을 등록할 수 있어요. 번역본과 출처를 함께 적어 주세요.'),
        h('button', { class: 'btn secondary', type: 'button', disabled: !state.online, onclick: () => verseSheet(null, day) }, '말씀 등록'),
      ),
    );
  }
  const by = memberById(verse.created_by);
  return h('section', { class: 'section' },
    h('div', { class: 'section-head' },
      h('h2', { class: 'section-title' }, '오늘의 말씀'),
      h('button', { class: 'text-btn', type: 'button', disabled: !state.online, onclick: () => verseSheet(verse, day) }, '수정'),
    ),
    h('figure', { class: 'verse' },
      h('blockquote', null, verse.body),
      h('figcaption', null,
        h('span', { class: 'verse-ref' }, formatRef(verse)),
        h('span', { class: 'verse-meta' }, `${verse.translation} · 출처: ${verse.source}`),
        by ? h('span', { class: 'verse-meta' }, `${by.display_name} 등록`) : null,
      ),
    ),
  );
}

function whoChips(doneIds) {
  return h('div', { class: 'who' },
    state.members.map((m) => {
      const done = doneIds.has(m.id);
      return h('span', { class: `who-chip ${done ? 'done' : ''}`, style: { '--c': m.color } },
        swatch(m.color, done ? 'filled' : 'outline'),
        m.display_name,
        h('span', { class: 'sr-only' }, done ? ' 완료' : ' 아직'));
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
    class: `check-btn ${mine ? 'on' : ''} ${pending ? 'pending' : ''}`,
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
      h('div', { class: 'habit-name' }, swatchShape(habit.kind), habit.name),
      whoChips(doneIds),
    ),
    btn,
  );
}

function swatchShape(kind) {
  return h('span', { class: `kind-mark ${shapeOf(kind)}`, 'aria-hidden': 'true' });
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
      }
    });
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
        h('div', { class: 'habit-name' }, swatchShape('exercise'), habit.name),
        whoChips(doneIds),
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
        sheet.close();
        render();
      } catch { /* 토스트로 안내됨 */ }
    },
  }, '이 기록 삭제') : null,
  );
  const sheet = openSheet(existing ? '운동 기록 수정' : '운동 기록', form);
}

function verseSheet(existing, day) {
  const prefs = (() => { try { return JSON.parse(storage.get(VERSE_PREF_KEY) || '{}'); } catch { return {}; } })();
  const date = h('input', { type: 'date', value: existing?.day || day, required: true });
  const book = h('input', { type: 'text', list: 'book-list', value: existing?.book || '', placeholder: '예: 시편', autocomplete: 'off' });
  const books = h('datalist', { id: 'book-list' }, BOOKS.map((b) => h('option', { value: b.name })));
  const chapter = h('input', { type: 'number', inputmode: 'numeric', min: '1', value: existing?.chapter ?? '' });
  const vs = h('input', { type: 'number', inputmode: 'numeric', min: '1', value: existing?.verse_start ?? '' });
  const ve = h('input', { type: 'number', inputmode: 'numeric', min: '1', value: existing?.verse_end ?? '', placeholder: '선택' });
  const body = h('textarea', { rows: '5', maxlength: '2000' });
  body.value = existing?.body || '';
  const translation = h('input', { type: 'text', maxlength: '60', value: existing?.translation || prefs.translation || '', placeholder: '예: 개역한글' });
  const source = h('input', { type: 'text', maxlength: '200', value: existing?.source || prefs.source || '', placeholder: '예: 대한성서공회, 사용 허가 범위' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, '저장');

  const form = h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const b = findBook(book.value);
      const row = {
        day: date.value,
        book: b?.name,
        chapter: Number(chapter.value),
        verse_start: Number(vs.value),
        verse_end: ve.value === '' ? null : Number(ve.value),
        body: body.value.trim(),
        translation: translation.value.trim(),
        source: source.value.trim(),
      };
      if (!D.isISODate(row.day)) { err.textContent = '날짜를 확인해 주세요.'; return; }
      if (!b) { err.textContent = '목록에 있는 성경 책 이름을 골라 주세요.'; return; }
      if (!Number.isInteger(row.chapter) || row.chapter < 1 || row.chapter > b.chapters) { err.textContent = `${b.name}은 1~${b.chapters}장까지 있어요.`; return; }
      if (!Number.isInteger(row.verse_start) || row.verse_start < 1 || row.verse_start > 176) { err.textContent = '시작 절을 확인해 주세요.'; return; }
      if (row.verse_end !== null && (!Number.isInteger(row.verse_end) || row.verse_end < row.verse_start)) { err.textContent = '끝 절은 시작 절보다 크거나 같아야 해요.'; return; }
      if (!row.body) { err.textContent = '본문을 적어 주세요.'; return; }
      if (!row.translation || !row.source) { err.textContent = '번역본과 출처를 모두 적어 주세요.'; return; }
      busy(btn, true, '저장 중…');
      try {
        const saved = await saving(() => api.saveVerse(existing ? row : { ...row, family_id: state.family.id }, existing?.id), { success: '말씀을 저장했어요.' });
        storage.set(VERSE_PREF_KEY, JSON.stringify({ translation: row.translation, source: row.source }));
        state.data.verses = state.data.verses.filter((v) => v.id !== saved.id);
        if (D.monthOf(saved.day) === state.loadedMonth) state.data.verses.push(saved);
        sheet.close();
        render();
      } catch (ex) {
        err.textContent = ex?.code === '23505' ? '그 날짜에는 이미 등록된 말씀이 있어요.' : friendlyError(ex);
        busy(btn, false);
      }
    },
  },
  h('p', { class: 'hint' }, '저작권이 있는 번역본은 사용 허가를 받은 경우에만 등록해 주세요. 날짜마다 한 구절을 등록할 수 있어요.'),
  field('날짜', date),
  field('성경', book), books,
  h('div', { class: 'three-col' }, field('장', chapter), field('시작 절', vs), field('끝 절', ve)),
  field('본문', body),
  field('번역본', translation),
  field('출처', source),
  err,
  btn,
  existing ? h('button', {
    class: 'btn danger-text wide', type: 'button',
    onclick: async () => {
      const ok = await confirmSheet({ title: '말씀 삭제', message: `${D.fmtShort(existing.day)}의 말씀(${formatRef(existing)})을 삭제할까요?`, confirm: '삭제', danger: true });
      if (!ok) return;
      try {
        await saving(() => api.deleteVerse(existing.id), { success: '삭제했어요.' });
        state.data.verses = state.data.verses.filter((v) => v.id !== existing.id);
        sheet.close();
        render();
      } catch { /* 토스트 */ }
    },
  }, '이 말씀 삭제') : null,
  );
  const sheet = openSheet(existing ? '말씀 수정' : '말씀 등록', form);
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
      }, swatchShape(x.kind), x.name)),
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
    const hasVerse = state.data.verses.some((v) => v.day === day);
    const shown = marks.slice(0, 8);
    const dow = (startDow + d - 1) % 7;
    cells.push(h('button', {
      class: `cal-cell ${day === today ? 'today' : ''} ${day > today ? 'future' : ''} ${dow === 0 ? 'sun' : ''}`,
      type: 'button',
      'aria-label': `${D.fmtShort(day)}, 기록 ${marks.length}개${hasVerse ? ', 말씀 있음' : ''}`,
      onclick: () => dayDetailSheet(day),
    },
    h('span', { class: 'cal-num' }, d),
    h('span', { class: 'cal-marks', 'aria-hidden': 'true' },
      shown.map((mk) => h('span', { class: `mark ${shapeOf(mk.habit.kind)}`, style: { '--c': mk.member.color } })),
      marks.length > shown.length ? h('span', { class: 'mark-more' }, `+${marks.length - shown.length}`) : null,
    ),
    ));
  }

  const legend = h('div', { class: 'legend' },
    h('span', null, swatchShape('bible'), '성경 읽기'),
    h('span', null, swatchShape('exercise'), '운동'),
    state.habits.some((x) => x.kind === 'check') ? h('span', null, swatchShape('check'), '그 밖의 항목') : null,
    h('span', { class: 'legend-note' }, '색은 구성원을 나타내요.'),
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
  const verse = state.data.verses.find((v) => v.day === day);
  const body = h('div', { class: 'detail' },
    verse
      ? h('figure', { class: 'verse compact' },
        h('blockquote', null, verse.body),
        h('figcaption', null, h('span', { class: 'verse-ref' }, formatRef(verse)), h('span', { class: 'verse-meta' }, `${verse.translation} · 출처: ${verse.source}`)))
      : h('p', { class: 'hint' }, '등록된 말씀이 없어요.'),
    state.habits.map((habit) => {
      if (habit.kind === 'exercise') {
        const list = state.data.workouts.filter((w) => w.day === day);
        return h('section', { class: 'detail-block' },
          h('h3', null, swatchShape('exercise'), habit.name),
          list.length ? h('ul', { class: 'entries' }, list.map((w) => workoutItem(w, { editable: false }))) : h('p', { class: 'hint' }, '기록 없음'));
      }
      const done = new Set(state.data.checks.filter((c) => c.day === day && c.habit_id === habit.id).map((c) => c.member_id));
      return h('section', { class: 'detail-block' },
        h('h3', null, swatchShape(habit.kind), habit.name),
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
          h('p', { class: 'hint' }, '이 코드나 링크를 가족에게 보내 주세요. 가입한 뒤 코드를 입력하면 이 공간에 참여해요.'),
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
        state.habits.map((x) => row(h('span', { class: 'with-mark' }, swatchShape(x.kind), x.name), x.kind === 'check' ? null : '기본', () => habitSheet(x), { needsOnline: true })),
        row('항목 추가', null, () => habitSheet(null), { needsOnline: true }),
      ),
      h('p', { class: 'hint pad' }, '물 마시기, 독서, 감사 일기처럼 가족이 함께 체크할 항목을 더할 수 있어요.'),
    ),

    h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, '성경 구절'),
      h('div', { class: 'group' },
        row('오늘 말씀 등록·수정', null, () => verseSheet(state.loadedMonth === D.monthOf(D.todayISO()) ? state.data.verses.find((v) => v.day === D.todayISO()) || null : null, D.todayISO()), { needsOnline: true }),
        row('CSV로 여러 날 가져오기', null, csvSheet, { needsOnline: true }),
      ),
      h('p', { class: 'hint pad' }, '앱에는 성경 본문이 들어 있지 않아요. 사용 허가를 받았거나 저작권이 만료된 번역본의 구절을 등록해 주세요.'),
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
      h('h2', { class: 'section-title' }, '계정'),
      h('div', { class: 'group' },
        row('이메일', state.session.user.email),
        owner ? row('가족 공간 이름 바꾸기', null, familyNameSheet, { needsOnline: true }) : null,
        row('비밀번호 변경', null, passwordSheet, { needsOnline: true }),
        row('로그아웃', null, async () => {
          const ok = await confirmSheet({ title: '로그아웃', message: '이 기기에서 로그아웃할까요? 기록은 그대로 남아 있어요.', confirm: '로그아웃' });
          if (ok) api.signOut().catch((e) => toast(friendlyError(e), 'error'));
        }),
        row('가족 공간 나가기', null, leaveFlow, { danger: true, needsOnline: true }),
      ),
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
      busy(btn, true, '저장 중…');
      try {
        const saved = await saving(() => api.updateMe(state.me.id, { display_name: name.value.trim(), color }), { success: '저장했어요.' });
        state.me = saved;
        state.members = state.members.map((m) => (m.id === saved.id ? saved : m));
        sheet.close();
        render();
      } catch (ex) { err.textContent = friendlyError(ex); busy(btn, false); }
    },
  },
  field('내 이름', name),
  h('div', { class: 'field' }, h('span', { class: 'label' }, '내 색상'), colorPicker(color, (c) => { color = c; }, takenBy),
    h('p', { class: 'hint' }, '체크 표시, 운동 기록, 달력에 이 색이 쓰여요.')),
  err, btn));
}

function memberSheet(m) {
  const sheet = openSheet(m.display_name, h('div', { class: 'stack' },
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
  ));
}

function habitSheet(habit) {
  const name = h('input', { type: 'text', maxlength: '20', value: habit?.name || '', placeholder: '예: 물 마시기' });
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
          const saved = await saving(() => api.renameHabit(habit.id, nm), { success: '저장했어요.' });
          state.habits = state.habits.map((x) => (x.id === saved.id ? saved : x));
        } else {
          const order = Math.max(10, ...state.habits.map((x) => x.sort_order)) + 1;
          const saved = await saving(() => api.addHabit(state.family.id, nm, order), { success: '항목을 추가했어요.' });
          state.habits.push(saved);
        }
        sheet.close();
        render();
      } catch (ex) { err.textContent = friendlyError(ex); busy(btn, false); }
    },
  },
  field('이름', name),
  habit && habit.kind !== 'check' ? h('p', { class: 'hint' }, '기본 항목은 이름만 바꿀 수 있어요.') : null,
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

function passwordSheet() {
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: '8' });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: '8' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, '변경');
  const sheet = openSheet('비밀번호 변경', h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      if (pw.value.length < 8) { err.textContent = '비밀번호는 8자 이상이어야 해요.'; return; }
      if (pw.value !== pw2.value) { err.textContent = '비밀번호가 서로 달라요.'; return; }
      busy(btn, true, '변경 중…');
      try {
        await api.updatePassword(pw.value);
        sheet.close();
        toast('비밀번호를 바꿨어요.');
      } catch (ex) { err.textContent = friendlyError(ex); busy(btn, false); }
    },
  }, field('새 비밀번호', pw, '8자 이상'), field('새 비밀번호 확인', pw2), err, btn));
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

function csvSheet() {
  const sample = `${CSV_HEADER.join(',')}\n2026-12-02,시편,23,1,2,"(허가받은 본문)",번역본 이름,출처와 허가 범위`;
  const area = h('textarea', { rows: '6', placeholder: sample, spellcheck: 'false', class: 'mono' });
  const file = h('input', { type: 'file', accept: '.csv,text/csv' });
  const report = h('div', { class: 'csv-report', 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn primary wide', type: 'button', disabled: true }, '가져오기');
  let valid = [];

  const analyze = () => {
    const { rows, errors } = validateVerseRows(parseCSV(area.value));
    valid = rows;
    clear(report).append(
      h('p', null, `가져올 수 있는 구절 ${rows.length}개`),
      errors.length ? h('ul', { class: 'error-list' }, errors.slice(0, 8).map((e) => h('li', null, e)), errors.length > 8 ? h('li', null, `외 ${errors.length - 8}건`) : null) : null,
    );
    btn.disabled = !rows.length;
  };
  area.addEventListener('input', analyze);
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    if (f.size > 2_000_000) { toast('2MB 이하 파일만 가져올 수 있어요.', 'error'); return; }
    area.value = await f.text();
    analyze();
  });
  btn.addEventListener('click', async () => {
    busy(btn, true, '가져오는 중…');
    try {
      const existing = await api.verseDaysIn(state.family.id, valid.map((r) => r.day));
      const toInsert = valid.filter((r) => !existing.has(r.day)).map((r) => ({ ...r, family_id: state.family.id }));
      for (let i = 0; i < toInsert.length; i += 200) {
        await saving(() => api.insertVerses(toInsert.slice(i, i + 200)));
      }
      const skipped = valid.length - toInsert.length;
      toast(`${toInsert.length}개를 가져왔어요.${skipped ? ` 이미 말씀이 있는 ${skipped}개 날짜는 건너뛰었어요.` : ''}`);
      sheet.close();
      refreshSoon();
    } catch (ex) {
      clear(report).append(h('p', { class: 'form-error' }, friendlyError(ex)));
      busy(btn, false);
    }
  });

  const sheet = openSheet('CSV로 말씀 가져오기', h('div', { class: 'stack' },
    h('p', { class: 'hint' }, '첫 줄은 아래 머리글이어야 해요. verse_end는 비워 둘 수 있어요. 이미 말씀이 있는 날짜는 건너뜁니다.'),
    h('pre', { class: 'code-sample' }, CSV_HEADER.join(',')),
    field('CSV 파일', file),
    field('또는 붙여넣기', area),
    report,
    btn,
  ));
}

// ── 서비스 워커 ───────────────────────────────────────
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW 등록 실패', e)));
}

boot();
