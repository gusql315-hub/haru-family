// Supabase 데이터 접근. 모든 권한 검사는 데이터베이스의 RLS가 최종적으로 수행합니다.
import { monthRange } from './dates.js';

let sb = null;
export function setClient(client) { sb = client; }
export function client() { return sb; }

function check({ data, error }) {
  if (error) throw error;
  return data;
}

// ── 인증 ──────────────────────────────────────────────
const redirectTo = () => `${location.origin}${location.pathname}`;

export async function signUp(email, password) {
  return check(await sb.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo() } }));
}
export async function signIn(email, password) {
  return check(await sb.auth.signInWithPassword({ email, password }));
}
export async function sendPasswordReset(email) {
  return check(await sb.auth.resetPasswordForEmail(email, { redirectTo: `${redirectTo()}?reset=1` }));
}
export async function updatePassword(password) {
  return check(await sb.auth.updateUser({ password }));
}
export async function signOut() {
  const { error } = await sb.auth.signOut();
  if (error) throw error;
}

// ── 가족 공간 ─────────────────────────────────────────
export async function loadBase(userId) {
  const me = check(await sb.from('members').select('*').eq('user_id', userId).maybeSingle());
  if (!me) return { me: null };
  const [family, members, habits] = await Promise.all([
    sb.from('families').select('*').eq('id', me.family_id).single().then(check),
    sb.from('members').select('*').order('created_at').then(check),
    sb.from('habits').select('*').order('sort_order').order('created_at').then(check),
  ]);
  return { me, family, members, habits };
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
export async function addHabit(familyId, name, sortOrder) {
  return check(await sb.from('habits').insert({ family_id: familyId, name, kind: 'check', sort_order: sortOrder }).select().single());
}
export async function renameHabit(id, name) {
  return check(await sb.from('habits').update({ name }).eq('id', id).select().single());
}
export async function deleteHabit(id) {
  check(await sb.from('habits').delete().eq('id', id));
}

// ── 월별 기록 ─────────────────────────────────────────
export async function loadMonth(familyId, ym) {
  const [from, to] = monthRange(ym);
  const [checks, workouts, verses] = await Promise.all([
    sb.from('checks').select('*').eq('family_id', familyId).gte('day', from).lte('day', to).then(check),
    sb.from('workouts').select('*').eq('family_id', familyId).gte('day', from).lte('day', to).order('created_at').then(check),
    sb.from('verses').select('*').eq('family_id', familyId).gte('day', from).lte('day', to).then(check),
  ]);
  return { checks, workouts, verses };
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

export async function saveVerse(row, id) {
  if (id) return check(await sb.from('verses').update(row).eq('id', id).select().single());
  return check(await sb.from('verses').insert(row).select().single());
}
export async function deleteVerse(id) {
  check(await sb.from('verses').delete().eq('id', id));
}
export async function verseDaysIn(familyId, days) {
  if (!days.length) return new Set();
  const rows = check(await sb.from('verses').select('day').eq('family_id', familyId).in('day', days));
  return new Set(rows.map((r) => r.day));
}
export async function insertVerses(rows) {
  if (!rows.length) return [];
  return check(await sb.from('verses').insert(rows).select('id'));
}
export async function countVersesFrom(familyId, fromDay) {
  const { count, error } = await sb.from('verses').select('id', { count: 'exact', head: true })
    .eq('family_id', familyId).gte('day', fromDay);
  if (error) throw error;
  return count || 0;
}
