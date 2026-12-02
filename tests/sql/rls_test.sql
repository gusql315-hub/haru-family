-- 가족 간 공유와 격리를 검증합니다. 실패하면 'FAIL'로 중단됩니다.
\set ON_ERROR_STOP on
\set QUIET on

create schema t;
grant usage on schema t to authenticated, anon;
create function t.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if not coalesce(cond, false) then raise exception 'FAIL: %', msg; end if;
  raise notice 'ok - %', msg;
end $$;
create function t.fails(q text, msg text) returns void language plpgsql as $$
begin
  begin
    execute q;
  exception when others then
    raise notice 'ok - % [%]', msg, sqlerrm;
    return;
  end;
  raise exception 'FAIL (오류가 나야 함): %', msg;
end $$;
grant execute on all functions in schema t to authenticated, anon;

-- 사용자 4명: A(엄마, 가족1 관리자), C(딸, 가족1 참여), B(다른 가족), D(코드 대입 시도자)
insert into auth.users values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'a@example.com'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'b@example.com'),
  ('cccccccc-0000-4000-8000-000000000003', 'c@example.com'),
  ('dddddddd-0000-4000-8000-000000000004', 'd@example.com'),
  ('eeeeeeee-0000-4000-8000-000000000005', 'e@example.com'),
  ('ffffffff-0000-4000-8000-000000000006', 'f@example.com'),
  ('99999999-0000-4000-8000-000000000007', 'g@example.com');

-- ── A: 가족 만들기 ─────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false);
select public.create_family('우리집', '엄마', '#E85A8A') as fam1 \gset
select t.ok((select count(*) from public.habits) = 2, 'A: 기본 항목 2개(성경 읽기, 운동) 생성');
select t.ok((select icon from public.habits where kind = 'bible') = 'bible' and (select icon from public.habits where kind = 'exercise') = 'dumbbell', 'A: 기본 항목에 성경책·덤벨 아이콘');
select t.fails($$select public.create_family('두번째', '엄마', '#E85A8A')$$, 'A: 두 번째 가족 생성 불가');
select invite_code as code1 from public.families \gset
select id as bible1 from public.habits where kind = 'bible' \gset
select public.my_member_id() as mem_a \gset

insert into public.checks (family_id, habit_id, member_id, day) values (:'fam1', :'bible1', :'mem_a', '2026-12-01');
insert into public.workouts (family_id, member_id, day, activity, duration_min) values (:'fam1', :'mem_a', '2026-12-01', '걷기', 30);
insert into public.messages (family_id, member_id, day, body) values (:'fam1', :'mem_a', '2026-12-01', '오늘도 힘내요');
select t.fails(format($$insert into public.messages (family_id, member_id, day, body) values (%L, %L, '2026-12-01', '   ')$$, :'fam1', :'mem_a'), 'A: 빈 한마디 거부');
insert into public.habits (family_id, name, kind, icon) values (:'fam1', '물 마시기', 'check', 'water');
select t.ok((select icon from public.habits where name = '물 마시기') = 'water', 'A: 새 항목에 아이콘 지정');
select t.fails(format($$insert into public.habits (family_id, name, kind, icon) values (%L, '이상한 항목', 'check', 'rocket')$$, :'fam1'), 'A: 목록에 없는 아이콘 거부');
update public.habits set icon = 'book' where kind = 'bible';
select t.ok((select icon from public.habits where kind = 'bible') = 'book', 'A: 기본 항목 아이콘 바꾸기 가능');
update public.habits set icon = 'bible' where kind = 'bible';
select t.fails(format($$insert into public.habits (family_id, name, kind) values (%L, '운동2', 'exercise')$$, :'fam1'), 'A: 기본 종류 항목 추가 불가');
select t.fails(format($$insert into public.checks (family_id, habit_id, member_id, day) values (%L, (select id from public.habits where kind='exercise'), %L, '2026-12-01')$$, :'fam1', :'mem_a'), 'A: 운동 항목에는 체크 대신 운동 기록 사용');
-- 연속 기록: 11/28은 쉬고 11/29~12/01 성경 읽기, 운동은 12/01 두 번
insert into public.checks (family_id, habit_id, member_id, day) values
  (:'fam1', :'bible1', :'mem_a', '2026-11-26'), (:'fam1', :'bible1', :'mem_a', '2026-11-27'),
  (:'fam1', :'bible1', :'mem_a', '2026-11-29'), (:'fam1', :'bible1', :'mem_a', '2026-11-30');
insert into public.workouts (family_id, member_id, day, activity) values (:'fam1', :'mem_a', '2026-12-01', '스트레칭');
select t.ok((select streak from public.family_streaks('2026-12-01') where habit_id = :'bible1') = 3
        and (select done_on_day from public.family_streaks('2026-12-01') where habit_id = :'bible1'), '연속: 쉬는 날 다음부터 3일째(당일 포함)');
select t.ok((select streak from public.family_streaks('2026-12-01') f join public.habits h on h.id = f.habit_id where h.kind = 'exercise') = 1, '연속: 하루 여러 번 운동해도 1일로 셈');
select t.ok((select streak from public.family_streaks('2026-12-02') where habit_id = :'bible1') = 3
        and not (select done_on_day from public.family_streaks('2026-12-02') where habit_id = :'bible1'), '연속: 다음 날 아직 안 했으면 이어 가는 중으로 표시');
select t.ok(not exists (select 1 from public.family_streaks('2026-12-03') where habit_id = :'bible1'), '연속: 하루 빠지면 끊김');
select t.ok((select streak from public.family_streaks('2026-11-27') where habit_id = :'bible1') = 2, '연속: 지난 날짜 기준으로도 계산');
delete from public.checks where member_id = :'mem_a' and day < '2026-12-01';
delete from public.workouts where activity = '스트레칭';
reset role;

-- ── B: 다른 가족 ───────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-4000-8000-000000000002', false);
select t.ok((select count(*) from public.families) = 0, 'B: 가입 전에는 어떤 가족도 보이지 않음');
select public.create_family('옆집', '아빠', '#3B82F6') as fam2 \gset
select t.ok((select count(*) from public.families) = 1 and (select id from public.families) = :'fam2'::uuid, 'B: 자기 가족만 보임');
select t.ok((select count(*) from public.checks) = 0, 'B: 가족1 체크 기록 안 보임');
select t.ok((select count(*) from public.workouts) = 0, 'B: 가족1 운동 기록 안 보임');
select t.ok((select count(*) from public.members) = 1, 'B: 가족1 구성원 안 보임');
select t.ok((select count(*) from public.messages) = 0, 'B: 가족1 한마디 안 보임');
select t.ok(not exists (select 1 from public.family_streaks('2026-12-01')), 'B: 가족1의 연속 기록 안 보임');
select t.fails(format($$insert into public.messages (family_id, member_id, day, body) values (%L, %L, '2026-12-01', 'x')$$, :'fam1', :'mem_a'), 'B: 가족1에 한마디 쓰기 불가');
update public.messages set body = '해킹' where family_id = :'fam1';
select t.ok((select count(*) from public.habits) = 2, 'B: 가족1 항목 안 보임');
select t.fails(format($$insert into public.checks (family_id, habit_id, member_id, day) values (%L, %L, %L, '2026-12-02')$$, :'fam1', :'bible1', :'mem_a'), 'B: 가족1에 기록 쓰기 불가');
update public.workouts set activity = '해킹' where family_id = :'fam1';
delete from public.checks where family_id = :'fam1';
delete from public.habits where family_id = :'fam1';
select t.fails($$insert into public.members (family_id, user_id, display_name, color) values ((select id from public.families limit 1), auth.uid(), 'x', '#000000')$$, 'B: members 직접 추가 불가');
select t.fails($$update public.families set invite_code = 'AAAAAAAA'$$, 'B: 초대 코드 직접 변경 불가');
select t.fails($$update public.members set role = 'owner'$$, 'B: 역할 직접 변경 불가');
reset role;
select t.ok((select activity from public.workouts where family_id = :'fam1') = '걷기', '가족1 운동 기록은 B의 수정 시도에도 그대로');
select t.ok((select body from public.messages where family_id = :'fam1') = '오늘도 힘내요', '가족1 한마디는 B의 수정 시도에도 그대로');
select t.ok((select count(*) from public.checks where family_id = :'fam1') = 1, '가족1 체크는 B의 삭제 시도에도 그대로');
select t.ok((select count(*) from public.habits where family_id = :'fam1') = 3, '가족1 항목은 B의 삭제 시도에도 그대로');

-- ── C: 초대 코드로 가족1 참여 ──────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-4000-8000-000000000003', false);
select t.ok((public.join_family('WRONG123', '딸', '#8A63D2')->>'error') = 'invalid_code', 'C: 틀린 코드 거부');
select t.ok((public.join_family(lower(:'code1'), '딸', '#8A63D2')->>'ok')::boolean, 'C: 올바른 코드(소문자 입력)로 참여');
select t.ok((select count(*) from public.members) = 2, 'C: 가족 구성원 2명 보임');
select t.ok((select count(*) from public.checks) = 1 and (select count(*) from public.workouts) = 1, 'C: 엄마의 기록이 보임(공유)');
select public.my_member_id() as mem_c \gset
insert into public.checks (family_id, habit_id, member_id, day) values (:'fam1', :'bible1', :'mem_c', '2026-12-01');
select t.fails(format($$insert into public.checks (family_id, habit_id, member_id, day) values (%L, %L, %L, '2026-12-05')$$, :'fam1', :'bible1', :'mem_a'), 'C: 엄마 이름으로 기록 추가 불가');
update public.workouts set activity = '바꿈' where member_id = :'mem_a';
delete from public.checks where member_id = :'mem_a';
select t.ok((select activity from public.workouts where member_id = :'mem_a') = '걷기', 'C: 엄마 운동 기록 수정 불가');
select t.ok((select count(*) from public.checks where member_id = :'mem_a') = 1, 'C: 엄마 체크 삭제 불가');
select t.ok((select body from public.messages) = '오늘도 힘내요', 'C: 엄마의 한마디가 보임');
insert into public.messages (family_id, member_id, day, body) values (:'fam1', :'mem_c', '2026-12-01', '고마워요');
select t.fails(format($$insert into public.messages (family_id, member_id, day, body) values (%L, %L, '2026-12-01', '가짜')$$, :'fam1', :'mem_a'), 'C: 엄마 이름으로 한마디 불가');
update public.messages set body = '바꿈' where member_id = :'mem_a';
delete from public.messages where member_id = :'mem_a';
select t.ok((select body from public.messages where member_id = :'mem_a') = '오늘도 힘내요', 'C: 엄마 한마디 수정·삭제 불가');
update public.messages set body = '정말 고마워요' where member_id = :'mem_c';
select t.ok((select body from public.messages where member_id = :'mem_c') = '정말 고마워요', 'C: 내 한마디 수정');
update public.members set color = '#22A06B' where id = :'mem_c';
update public.members set display_name = '바꿈' where id = :'mem_a';
select t.ok((select color from public.members where id = :'mem_c') = '#22A06B', 'C: 내 색상 변경');
select t.ok((select display_name from public.members where id = :'mem_a') = '엄마', 'C: 엄마 이름 변경 불가');
select t.fails($$select public.regenerate_invite_code()$$, 'C: 관리자가 아니면 초대 코드 재발급 불가');
delete from public.habits where kind = 'bible';
select t.ok((select count(*) from public.habits where kind = 'bible') = 1, 'C: 기본 항목(성경 읽기) 삭제 불가');
delete from public.habits where name = '물 마시기';
select t.ok((select count(*) from public.habits) = 2, 'C: 추가 항목 삭제 가능');
reset role;

-- ── A: 실시간/공유 확인 및 관리자 기능 ───────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false);
select t.ok((select count(*) from public.checks) = 2, 'A: 딸의 체크가 보임');
select public.regenerate_invite_code() as code1b \gset
select t.ok(:'code1b' <> :'code1' and :'code1b' ~ '^[A-Z2-9]{8}$', 'A: 초대 코드 재발급');
reset role;

-- ── D: 초대 코드 대입 제한 ─────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'dddddddd-0000-4000-8000-000000000004', false);
select public.join_family('AAAAAAA' || n::text, 'x', '#000000') from generate_series(2, 9) n \g /dev/null
select public.join_family('BBBBBBB2', 'x', '#000000') \g /dev/null
select public.join_family('BBBBBBB3', 'x', '#000000') \g /dev/null
select t.ok((public.join_family(:'code1b', 'x', '#000000')->>'error') = 'too_many_attempts', 'D: 10회 실패 후 올바른 코드도 잠시 차단');
reset role;

-- ── 같은 이름 막기 ─────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-4000-8000-000000000003', false);
select t.fails($$update public.members set display_name = ' 엄마 ' where user_id = auth.uid()$$, 'C: 가족 안의 다른 사람 이름으로 바꾸기 불가');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-4000-8000-000000000005', false);
select t.ok((public.join_family(:'code1b', '딸', '#000000')->>'error') = 'name_taken', 'E: 같은 이름으로 참여 불가');
select t.ok((select count(*) from public.members) = 0, 'E: 참여 실패 후 가족이 보이지 않음');
reset role;

-- ── 이름 + 비밀번호로 다른 기기에서 들어오기 ──────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false);
select t.ok(not public.has_password(), 'A: 처음에는 비밀번호 없음');
select t.fails($$select public.set_my_password('12')$$, 'A: 너무 짧은 비밀번호 거부');
select public.set_my_password('엄마1234');
select t.ok(public.has_password(), 'A: 비밀번호 설정');
select t.fails($$select * from public.member_passwords$$, 'A: 저장된 비밀번호 직접 읽기 불가');
reset role;
select t.ok((select pw_hash from public.member_passwords where member_id = :'mem_a') like '$2%' , '비밀번호는 bcrypt 해시로만 저장');
set role authenticated;
select set_config('request.jwt.claim.sub', 'ffffffff-0000-4000-8000-000000000006', false);
select t.ok((public.login_member(:'code1b', '딸', 'abcd')->>'error') = 'no_password', 'F: 비밀번호 없는 구성원은 로그인 불가');
select t.ok((public.login_member(:'code1b', '없는사람', 'abcd')->>'error') = 'wrong_login', 'F: 없는 이름 거부');
select t.ok((public.login_member('ZZZZZZZZ', '엄마', '엄마1234')->>'error') = 'invalid_code', 'F: 틀린 초대 코드 거부');
select public.login_member(:'code1b', '엄마', 'wrong' || n::text) from generate_series(1, 4) n \g /dev/null
select t.ok((public.login_member(:'code1b', ' 엄마 ', 'nope')->>'error') = 'wrong_login', 'F: 틀린 비밀번호 거부');
select t.ok((public.login_member(:'code1b', '엄마', '엄마1234')->>'error') = 'locked', 'F: 5번 틀리면 맞는 비밀번호도 잠시 잠김');
select t.ok(public.my_member_id() is null, 'F: 로그인 실패 후 가족 구성원 아님');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false);
select t.ok(public.my_member_id() = :'mem_a'::uuid, 'A: 다른 기기의 시도에도 엄마 자리는 그대로');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-4000-8000-000000000003', false);
select public.set_my_password('abcd');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', '99999999-0000-4000-8000-000000000007', false);
select t.ok((public.login_member(lower(:'code1b'), '딸', 'abcd')->>'ok')::boolean, 'G: 초대 코드 + 이름 + 비밀번호로 딸 자리에 로그인');
select t.ok(public.my_member_id() = :'mem_c'::uuid and (select count(*) from public.messages where member_id = :'mem_c') = 1, 'G: 딸의 예전 기록이 내 기록으로 보임');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-4000-8000-000000000003', false);
select t.ok(public.my_member_id() is null and (select count(*) from public.messages) = 0, 'C(예전 기기): 새 기기에서 로그인하면 자리를 잃고 기록도 안 보임');
reset role;

-- ── 관리자 비밀번호 초기화 ───────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', '99999999-0000-4000-8000-000000000007', false);
select t.fails(format($$select public.admin_reset_password(%L)$$, :'mem_a'), 'G(딸): 관리자가 아니면 초기화 불가');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false);
select t.fails(format($$select public.admin_reset_password(%L)$$, :'mem_a'), 'A: 관리자 자신은 초기화 대신 직접 변경');
select t.fails(format($$select public.admin_reset_password(%L)$$, (select id from public.members m where false)), 'A: 없는 구성원 초기화 불가');
select public.admin_reset_password(:'mem_c') as temp_c \gset
select t.ok(:'temp_c' ~ '^[0-9]{6}$', 'A: 딸 비밀번호를 6자리 임시 비밀번호로 초기화');
reset role;
select t.ok((select must_change from public.member_passwords where member_id = :'mem_c'), '초기화 후 새 비밀번호 필요 표시');
select t.ok((select pw_hash from public.member_passwords where member_id = :'mem_c') like '$2%', '임시 비밀번호도 해시로만 저장');
set role authenticated;
select set_config('request.jwt.claim.sub', '99999999-0000-4000-8000-000000000007', false);
select t.ok((public.password_status()->>'must_change')::boolean, 'G(딸, 쓰던 기기): 관리자가 초기화했다는 표시가 보임');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-4000-8000-000000000003', false);
select t.ok((public.login_member(:'code1b', '딸', 'abcd')->>'error') = 'wrong_login', 'C: 초기화 전 비밀번호는 더 이상 안 됨');
select t.ok((public.login_member(:'code1b', '딸', :'temp_c')->>'must_change')::boolean, 'C: 임시 비밀번호로 들어오면 새 비밀번호 정하라고 알려 줌');
select public.set_my_password('새비번99');
select t.ok(not (public.password_status()->>'must_change')::boolean, 'C: 새 비밀번호를 정하면 표시가 사라짐');
reset role;
-- 다른 가족 관리자는 우리 가족 구성원을 초기화할 수 없음
set role authenticated;
select set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-4000-8000-000000000002', false);
select t.fails(format($$select public.admin_reset_password(%L)$$, :'mem_c'), 'B(다른 가족 관리자): 가족1 구성원 초기화 불가');
reset role;
-- 임시 비밀번호는 24시간이 지나면 못 씀
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false);
select public.admin_reset_password(:'mem_c') as temp_c2 \gset
reset role;
update public.member_passwords set reset_at = now() - interval '25 hours' where member_id = :'mem_c';
set role authenticated;
select set_config('request.jwt.claim.sub', 'ffffffff-0000-4000-8000-000000000006', false);
select t.ok((public.login_member(:'code1b', '딸', :'temp_c2')->>'error') = 'temp_expired', 'F: 24시간 지난 임시 비밀번호 거부');
reset role;

-- ── 빈 익명 계정 자동 정리 ─────────────────────────────────
insert into auth.users (id, email, is_anonymous, created_at) values
  ('0e0e0e0e-0000-4000-8000-000000000011', null, true, now() - interval '40 days'),
  ('0e0e0e0e-0000-4000-8000-000000000012', null, true, now() - interval '3 days'),
  ('0e0e0e0e-0000-4000-8000-000000000013', 'old@example.com', false, now() - interval '40 days');
update auth.users set is_anonymous = true, created_at = now() - interval '40 days' where id = 'aaaaaaaa-0000-4000-8000-000000000001';
select public.cleanup_empty_anonymous_users() as cleaned \gset
select t.ok(not exists (select 1 from auth.users where id = '0e0e0e0e-0000-4000-8000-000000000011'), '정리: 30일 넘은 빈 익명 계정 삭제');
select t.ok(exists (select 1 from auth.users where id = '0e0e0e0e-0000-4000-8000-000000000012'), '정리: 최근 계정은 그대로');
select t.ok(exists (select 1 from auth.users where id = '0e0e0e0e-0000-4000-8000-000000000013'), '정리: 익명이 아닌 계정은 그대로');
select t.ok(exists (select 1 from auth.users where id = 'aaaaaaaa-0000-4000-8000-000000000001'), '정리: 가족 구성원 계정은 오래돼도 절대 안 지움');
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false);
select t.fails($$select public.cleanup_empty_anonymous_users()$$, '정리 함수는 앱에서 부를 수 없음');
reset role;

-- ── anon(로그인 전) 접근 차단 ──────────────────────────────
set role anon;
select set_config('request.jwt.claim.sub', '', false);
select t.fails($$select * from public.checks$$, 'anon: 기록 읽기 불가');
select t.fails($$select public.join_family('X', 'x', '#000000')$$, 'anon: RPC 실행 불가');
select t.fails($$select * from public.family_streaks('2026-12-01')$$, 'anon: 연속 기록 조회 불가');
reset role;

-- ── 관리자 나가기 → 권한 승계 ──────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-4000-8000-000000000001', false);
select public.leave_family();
select t.ok((select count(*) from public.families) = 0, 'A: 나간 뒤 가족1이 보이지 않음');
reset role;
select t.ok((select role from public.members where id = :'mem_c') = 'owner', '관리자가 나가면 딸이 관리자가 됨');
select t.ok((select count(*) from public.checks where member_id = :'mem_a') = 0, '나간 구성원의 기록 삭제');
select t.ok((select count(*) from public.messages where member_id = :'mem_a') = 0, '나간 구성원의 한마디 삭제');

select t.ok(true, '모든 SQL 테스트 통과');
