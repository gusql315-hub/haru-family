// 작은 DOM 도우미, 토스트, 저장 상태 표시, 바텀시트

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  // 브라우저 기본 검증 대신 화면의 한국어 안내 문구로 검증합니다.
  if (tag === 'form') el.noValidate = true;
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk, sv);
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'value') {
        el.value = v;
      } else if (v === true) {
        el.setAttribute(k, '');
      } else {
        el.setAttribute(k, v);
      }
    }
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// 비운 요소를 돌려줍니다. 이 요소의 append는 null·false를 건너뛰어,
// 조건부로 넣는 자식(예: cond ? h(...) : null)이 화면에 "null" 글자로 보이지 않게 합니다.
export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  if (!el.__safeAppend) {
    const native = Element.prototype.append;
    el.append = (...kids) => native.apply(el, kids.flat(Infinity).filter((c) => c != null && c !== false));
    el.__safeAppend = true;
  }
  return el;
}

// ── 토스트 ────────────────────────────────────────────
let toastTimer;
export function toast(message, kind = 'info') {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(el);
  }
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), kind === 'error' ? 4500 : 2200);
}

// ── 저장 상태 (헤더의 작은 표시) ─────────────────────
// 화면을 다시 그려도 상태가 사라지지 않도록 현재 값을 보관합니다.
let statusTimer;
let statusKind = null;
const STATUS_TEXT = { saving: '저장 중…', saved: '저장됨', error: '저장 실패', loading: '불러오는 중…' };
function paintStatus(el) {
  el.textContent = STATUS_TEXT[statusKind] || '';
  el.dataset.kind = statusKind || '';
  return el;
}
export function saveStatusEl() {
  return paintStatus(h('span', { id: 'save-status', class: 'save-status', 'aria-live': 'polite' }));
}
export function setSaveStatus(kind) {
  clearTimeout(statusTimer);
  statusKind = kind;
  const el = document.getElementById('save-status');
  if (el) paintStatus(el);
  if (kind === 'saved') statusTimer = setTimeout(() => setSaveStatus(null), 1800);
}

// 저장 작업을 감싸 상태 표시와 오류 메시지를 일관되게 처리
export async function saving(fn, { success } = {}) {
  setSaveStatus('saving');
  try {
    const result = await fn();
    setSaveStatus('saved');
    if (success) toast(success);
    return result;
  } catch (e) {
    setSaveStatus('error');
    toast(friendlyError(e), 'error');
    console.error(e);
    throw e;
  }
}

export function friendlyError(e) {
  if (!navigator.onLine) return '인터넷에 연결되어 있지 않아요. 연결을 확인한 뒤 다시 시도해 주세요.';
  const msg = String(e?.message || e || '');
  const code = e?.code;
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return '서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.';
  if (/Invalid login credentials/i.test(msg)) return '이메일 또는 비밀번호가 맞지 않아요.';
  if (/already registered|already been registered/i.test(msg)) return '이미 가입된 이메일이에요. 로그인해 주세요.';
  if (/Email not confirmed/i.test(msg)) return '이메일 인증을 먼저 마쳐 주세요. 메일함을 확인해 주세요.';
  if (/Password should be|weak password/i.test(msg)) return '비밀번호가 너무 약해요. 8자 이상으로 영문과 숫자를 섞어 주세요.';
  if (/rate limit|too many/i.test(msg)) return '요청이 많아요. 잠시 후 다시 시도해 주세요.';
  if (/JWT|session/i.test(msg) && /expired|invalid/i.test(msg)) return '로그인이 만료됐어요. 다시 로그인해 주세요.';
  if (code === '23505') return '이미 같은 기록이 있어요.';
  if (code === '42501' || /row-level security|permission denied/i.test(msg)) return '이 작업을 할 권한이 없어요.';
  if (code === '23514') return '입력한 값을 확인해 주세요. 길이나 범위가 맞지 않아요.';
  if (/already_in_family/.test(msg)) return '이미 가족 공간에 참여하고 있어요.';
  if (/owner_only/.test(msg)) return '관리자만 할 수 있어요.';
  return '문제가 생겼어요. 잠시 후 다시 시도해 주세요.';
}

// ── 바텀시트 ──────────────────────────────────────────
const openSheets = new Set();
export function closeAllSheets() {
  for (const close of [...openSheets]) close(true);
}
export function openSheet(title, body, { onClose } = {}) {
  const prevFocus = document.activeElement;
  let closed = false;
  const close = (immediate = false) => {
    if (closed) return;
    closed = true;
    openSheets.delete(close);
    backdrop.inert = true;              // 닫히는 동안(애니메이션) 입력·탭이 닿지 않게
    backdrop.style.pointerEvents = 'none';
    backdrop.classList.remove('open');
    document.removeEventListener('keydown', onKey);
    if (immediate === true) backdrop.remove(); else setTimeout(() => backdrop.remove(), 200);
    document.body.classList.remove('no-scroll');
    if (prevFocus && prevFocus.focus) prevFocus.focus();
    onClose && onClose();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const panel = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'sheet-head' },
      h('h2', null, title),
      h('button', { class: 'text-btn', type: 'button', onclick: () => close() }, '닫기'),
    ),
    h('div', { class: 'sheet-body' }, body),
  );
  const backdrop = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === backdrop) close(); } }, panel);
  document.body.append(backdrop);
  openSheets.add(close);
  document.body.classList.add('no-scroll');
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => {
    backdrop.classList.add('open');
    const first = panel.querySelector('input, textarea, select');
    if (first && window.matchMedia('(pointer: fine)').matches) first.focus();
  });
  return { close, panel };
}

export function confirmSheet({ title, message, confirm = '확인', danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v) => { answered = true; resolve(v); sheet.close(); };
    const body = h('div', null,
      h('p', { class: 'sheet-text' }, message),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn secondary', type: 'button', onclick: () => done(false) }, '취소'),
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, type: 'button', onclick: () => done(true) }, confirm),
      ),
    );
    const sheet = openSheet(title, body, { onClose: () => { if (!answered) resolve(false); } });
  });
}

// ── 폼 도우미 ─────────────────────────────────────────
export function field(label, input, hint) {
  const id = input.id || `f-${Math.random().toString(36).slice(2, 8)}`;
  input.id = id;
  return h('div', { class: 'field' },
    h('label', { for: id }, label),
    input,
    hint ? h('p', { class: 'hint' }, hint) : null,
  );
}

export function busy(button, on, label) {
  if (!button) return;
  if (on) {
    button.dataset.label = button.textContent;
    button.disabled = true;
    button.textContent = label || '처리 중…';
  } else {
    button.disabled = false;
    if (button.dataset.label) button.textContent = button.dataset.label;
  }
}
