// 테스트 전용: supabase-js 대신 주입되는 메모리 백엔드. 앱 배포물에는 포함되지 않습니다.
// 화면 흐름 확인용이며, 실제 권한 검증은 tests/sql 에서 PostgreSQL로 합니다.
const LS = 'mock-db';
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function load() {
  const seed = window.__MOCK_SEED__;
  const saved = localStorage.getItem(LS);
  if (saved) return JSON.parse(saved);
  const empty = { users: [], session: null, families: [], members: [], habits: [], checks: [], workouts: [], messages: [], passwords: [], failures: [] };
  return seed ? { ...empty, ...seed } : empty;
}
const db = load();
const persist = () => localStorage.setItem(LS, JSON.stringify(db));
persist();

const listeners = new Set();
const emit = (event) => listeners.forEach((cb) => cb(event, db.session));
const uid = () => db.session?.user?.id;
const myMember = () => db.members.find((m) => m.user_id === uid());
const delay = (v) => new Promise((r) => setTimeout(() => r(v), 60));
const err = (message, code) => ({ data: null, error: { message, code } });

class Query {
  constructor(table) { Object.assign(this, { table, filters: [], op: 'select', payload: null, one: false, maybe: false, orders: [], head: false }); }
  select(_c, opts) { if (opts?.head) this.head = true; return this; }
  eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
  gte(c, v) { this.filters.push((r) => r[c] >= v); return this; }
  lte(c, v) { this.filters.push((r) => r[c] <= v); return this; }
  in(c, vs) { this.filters.push((r) => vs.includes(r[c])); return this; }
  order(c) { this.orders.push(c); return this; }
  insert(p) { this.op = 'insert'; this.payload = p; return this; }
  update(p) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  single() { this.one = true; return this; }
  maybeSingle() { this.maybe = true; return this; }
  then(res, rej) { return delay().then(() => this.exec()).then(res, rej); }
  exec() {
    if (window.__MOCK_FAIL__) return err('Failed to fetch');
    const me = myMember();
    const rows = db[this.table];
    // RLS 흉내: 내 가족 행만
    const scoped = (r) => {
      if (this.table === 'families') return me && r.id === me.family_id;
      if (this.table === 'members' && this.filters.length && !me) return r.user_id === uid();
      return me && r.family_id === me.family_id;
    };
    if (this.op === 'insert') {
      const list = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((p) => ({
        id: uuid(), created_at: now(), updated_at: now(), note: null, ...p,
      }));
      if (this.table === 'checks' && list.some((n) => rows.some((r) => r.habit_id === n.habit_id && r.member_id === n.member_id && r.day === n.day))) return err('duplicate', '23505');
      rows.push(...list);
      persist();
      return { data: this.one ? list[0] : list, error: null };
    }
    let found = rows.filter(scoped).filter((r) => this.filters.every((f) => f(r)));
    if (this.op === 'update') {
      found.forEach((r) => Object.assign(r, this.payload, { updated_at: now() }));
      persist();
      return { data: this.one ? found[0] : found, error: null };
    }
    if (this.op === 'delete') {
      db[this.table] = rows.filter((r) => !found.includes(r));
      persist();
      return { data: null, error: null };
    }
    for (const c of [...this.orders].reverse()) found = [...found].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0));
    if (this.head) return { data: null, count: found.length, error: null };
    if (this.one) return found[0] ? { data: found[0], error: null } : err('not found', 'PGRST116');
    if (this.maybe) return { data: found[0] || null, error: null };
    return { data: found, error: null };
  }
}

const code = () => Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('');

const rpcs = {
  create_family({ p_family_name, p_display_name, p_color }) {
    const fid = uuid();
    db.families.push({ id: fid, name: p_family_name, invite_code: code(), created_by: uid(), created_at: now() });
    db.members.push({ id: uuid(), family_id: fid, user_id: uid(), display_name: p_display_name, color: p_color, role: 'owner', created_at: now() });
    db.habits.push({ id: uuid(), family_id: fid, name: '성경 읽기', kind: 'bible', sort_order: 1, icon: 'bible', created_at: now() });
    db.habits.push({ id: uuid(), family_id: fid, name: '운동', kind: 'exercise', sort_order: 2, icon: 'dumbbell', created_at: now() });
    return fid;
  },
  join_family({ p_code, p_display_name, p_color }) {
    const f = db.families.find((x) => x.invite_code === p_code);
    if (!f) return { ok: false, error: 'invalid_code' };
    if (db.members.some((m) => m.family_id === f.id && m.display_name.trim().toLowerCase() === p_display_name.trim().toLowerCase())) return { ok: false, error: 'name_taken' };
    db.members.push({ id: uuid(), family_id: f.id, user_id: uid(), display_name: p_display_name, color: p_color, role: 'member', created_at: now() });
    return { ok: true, family_id: f.id };
  },
  set_my_password({ p_password }) {
    db.passwords = (db.passwords || []).filter((p) => p.member_id !== myMember().id);
    db.passwords.push({ member_id: myMember().id, pw: p_password, must_change: false, reset_at: null });
    return null;
  },
  password_status() {
    const p = (db.passwords || []).find((x) => x.member_id === myMember()?.id);
    return { has_password: Boolean(p), must_change: Boolean(p?.must_change), reset_at: p?.reset_at || null };
  },
  admin_reset_password({ p_member_id }) {
    const code = String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
    db.passwords = (db.passwords || []).filter((p) => p.member_id !== p_member_id);
    db.passwords.push({ member_id: p_member_id, pw: code, must_change: true, reset_at: now() });
    db.failures = (db.failures || []).filter((x) => x !== p_member_id);
    return code;
  },
  login_member({ p_code, p_name, p_password }) {
    const f = db.families.find((x) => x.invite_code === p_code);
    if (!f) return { ok: false, error: 'invalid_code' };
    const m = db.members.find((x) => x.family_id === f.id && x.display_name.trim().toLowerCase() === p_name.trim().toLowerCase());
    if (!m) return { ok: false, error: 'wrong_login' };
    const p = (db.passwords || []).find((x) => x.member_id === m.id);
    if (!p) return { ok: false, error: 'no_password' };
    db.failures = db.failures || [];
    if (db.failures.filter((x) => x === m.id).length >= 5) return { ok: false, error: 'locked' };
    if (p.pw !== p_password) { db.failures.push(m.id); return { ok: false, error: 'wrong_login' }; }
    m.user_id = uid();
    return { ok: true, family_id: f.id, must_change: Boolean(p.must_change) };
  },
  family_streaks({ p_day }) {
    const me = myMember();
    if (!me) return [];
    const ex = db.habits.find((x) => x.family_id === me.family_id && x.kind === 'exercise');
    const days = new Map();
    const add = (m, hId, d) => { if (d > p_day) return; const k = `${m}|${hId}`; if (!days.has(k)) days.set(k, new Set()); days.get(k).add(d); };
    db.checks.filter((c) => c.family_id === me.family_id).forEach((c) => add(c.member_id, c.habit_id, c.day));
    if (ex) db.workouts.filter((w) => w.family_id === me.family_id).forEach((w) => add(w.member_id, ex.id, w.day));
    const shift = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
    const out = [];
    for (const [k, set] of days) {
      const [member_id, habit_id] = k.split('|');
      const doneOnDay = set.has(p_day);
      let d = doneOnDay ? p_day : shift(p_day, -1);
      let n = 0;
      while (set.has(d)) { n++; d = shift(d, -1); }
      if (n) out.push({ member_id, habit_id, streak: n, done_on_day: doneOnDay });
    }
    return out;
  },
  regenerate_invite_code() { const f = db.families.find((x) => x.id === myMember().family_id); f.invite_code = code(); return f.invite_code; },
  leave_family() { const m = myMember(); db.members = db.members.filter((x) => x.id !== m.id); return null; },
  remove_member({ p_member_id }) { db.members = db.members.filter((x) => x.id !== p_member_id); return null; },
};

export function createClient() {
  return {
    auth: {
      onAuthStateChange(cb) { listeners.add(cb); setTimeout(() => cb('INITIAL_SESSION', db.session)); return { data: { subscription: { unsubscribe: () => listeners.delete(cb) } } }; },
      async signInAnonymously() {
        await delay();
        if (window.__MOCK_NO_ANON__) return err('Anonymous sign-ins are disabled', 'anonymous_provider_disabled');
        const user = { id: uuid(), is_anonymous: true };
        db.users.push(user);
        db.session = { user };
        persist();
        setTimeout(() => emit('SIGNED_IN'));
        return { data: { user, session: db.session }, error: null };
      },
      async signUp({ email }) {
        await delay();
        if (db.users.some((u) => u.email === email)) return err('User already registered');
        const user = { id: uuid(), email };
        db.users.push(user);
        db.session = { user };
        persist();
        setTimeout(() => emit('SIGNED_IN'));
        return { data: { user, session: db.session }, error: null };
      },
      async signInWithPassword({ email }) {
        await delay();
        const user = db.users.find((u) => u.email === email);
        if (!user) return err('Invalid login credentials');
        db.session = { user };
        persist();
        setTimeout(() => emit('SIGNED_IN'));
        return { data: { user, session: db.session }, error: null };
      },
      async signOut() { db.session = null; persist(); setTimeout(() => emit('SIGNED_OUT')); return { error: null }; },
      async resetPasswordForEmail() { await delay(); return { data: {}, error: null }; },
      async updateUser() { await delay(); return { data: { user: db.session.user }, error: null }; },
    },
    from: (t) => new Query(t),
    async rpc(name, args) {
      await delay();
      if (window.__MOCK_FAIL__) return err('Failed to fetch');
      const data = rpcs[name](args || {});
      persist();
      return { data, error: null };
    },
    channel() {
      const ch = { on() { return ch; }, subscribe(cb) { setTimeout(() => cb('SUBSCRIBED'), 30); return ch; } };
      return ch;
    },
    removeChannel() {},
  };
}
