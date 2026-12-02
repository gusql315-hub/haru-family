// Supabase 데이터 접근. 모든 권한 검사는 데이터베이스의 RLS가 최종적으로 수행합니다.
import { monthRange } from './dates.js';

let sb = null;
export function setClient(client) { sb = client; }
export function client() { return sb; }

function check({ data, error }) {
  if (error) throw error;
  return data;
}

// ── 인증: 가입 없이 기기마다 익명 계정 ─────────────────
export async function signInAnonymously() {
  return check(await sb.auth.signInAnonymously());
}

// ── 가족 공간 ─────────────────────────────────────────
export async function loadBase(userId) {
  const me = check(await sb.from('members').select('*').eq('user_id', userId).maybeSingle());
  if (!me) return { me: null };
  const [family, members, habits, pw] = await Promise.all([
    sb.from('families').select('*').eq('id', me.family_id).single().then(check),
    sb.from('members').select('*').order('created_at').then(check),
    sb.from('habits').select('*').order('sort_order').order('created_at').then(check),
    sb.rpc('password_status').then(check),
  ]);
  return {
    me, family, members, habits,
    hasPassword: Boolean(pw?.has_password), mustChangePw: Boolean(pw?.must_change), pwResetAt: pw?.reset_at || null,
  };
}

export async function createFamily(familyName, displayName, color) {
  return check(await sb.rpc('create_family', { p_family_name: familyName, p_display_name: displayName, p_color: color }));
}
export async function joinFamily(code, displayName, color) {
  return check(await sb.rpc('join_family', { p_code: code, p_display_name: displayName, p_color: color }));
}
export async function regenerateInviteCode() {
  return check(await sb.rpc('regenerate_invite_code'));
}
export async function leaveFamily() {
  return check(await sb.rpc('leave_family'));
}
export async function setMyPassword(password) {
  return check(await sb.rpc('set_my_password', { p_password: password }));
}
export async function loginMember(code, name, password) {
  return check(await sb.rpc('login_member', { p_code: code, p_name: name, p_password: password }));
}
export async function adminResetPassword(memberId) {
  return check(await sb.rpc('admin_reset_password', { p_member_id: memberId }));
}
export async function removeMember(memberId) {
  return check(await sb.rpc('remove_member', { p_member_id: memberId }));
}
export async function renameFamily(id, name) {
  return check(await sb.from('families').update({ name }).eq('id', id).select().single());
}
export async function updateMe(id, patch) {
  return check(await sb.from('members').update(patch).eq('id', id).select().single());
}

// ── 항목 ──────────────────────────────────────────────
export async function addHabit(familyId, name, sortOrder, icon) {
  return check(await sb.from('habits').insert({ family_id: familyId, name, kind: 'check', sort_order: sortOrder, icon }).select().single());
}
export async function updateHabit(id, patch) {
  return check(await sb.from('habits').update(patch).eq('id', id).select().single());
}
export async function deleteHabit(id) {
  check(await sb.from('habits').delete().eq('id', id));
}

// ── 월별 기록 ─────────────────────────────────────────
export async function loadMonth(familyId, ym) {
  const [from, to] = monthRange(ym);
  const [checks, workouts, messages] = await Promise.all([
    sb.from('checks').select('*').eq('family_id', familyId).gte('day', from).lte('day', to).then(check),
    sb.from('workouts').select('*').eq('family_id', familyId).gte('day', from).lte('day', to).order('created_at').then(check),
    sb.from('messages').select('*').eq('family_id', familyId).gte('day', from).lte('day', to).order('created_at').then(check),
  ]);
  return { checks, workouts, messages };
}

// 구성원·항목별 연속 기록(그날까지 며칠째 이어 왔는지). 계산은 DB 함수가 우리 가족 기록으로만 합니다.
export async function familyStreaks(day) {
  return check(await sb.rpc('family_streaks', { p_day: day }));
}

export async function addCheck(row) {
  return check(await sb.from('checks').insert(row).select().single());
}
export async function deleteCheck(id) {
  check(await sb.from('checks').delete().eq('id', id));
}

export async function saveWorkout(row, id) {
  if (id) return check(await sb.from('workouts').update(row).eq('id', id).select().single());
  return check(await sb.from('workouts').insert(row).select().single());
}
export async function deleteWorkout(id) {
  check(await sb.from('workouts').delete().eq('id', id));
}

export async function saveMessage(row, id) {
  if (id) return check(await sb.from('messages').update(row).eq('id', id).select().single());
  return check(await sb.from('messages').insert(row).select().single());
}
export async function deleteMessage(id) {
  check(await sb.from('messages').delete().eq('id', id));
}
