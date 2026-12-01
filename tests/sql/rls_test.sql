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
insert into public.verses (family_id, day, book, chapter, verse_start, body, translation, source)
  values (:'fam1', '2026-12-01', '시편', 23, 1, '(테스트용 본문)', '테스트 번역', '테스트 출처');
select t.ok((select created_by from public.verses) = :'mem_a'::uuid, 'A: 구절 등록자 자동 기록');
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
reset role;

-- ── B: 다른 가족 ───────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-4000-8000-000000000002', false);
select t.ok((select count(*) from public.families) = 0, 'B: 가입 전에는 어떤 가족도 보이지 않음');
select public.create_family('옆집', '아빠', '#3B82F6') as fam2 \gset
select t.ok((select count(*) from public.families) = 1 and (select id from public.families) = :'fam2'::uuid, 'B: 자기 가족만 보임');
select t.ok((select count(*) from public.checks) = 0, 'B: 가족1 체크 기록 안 보임');
select t.ok((select count(*) from public.workouts) = 0, 'B: 가족1 운동 기록 안 보임');
select t.ok((select count(*) from public.verses) = 0, 'B: 가족1 구절 안 보임');
select t.ok((select count(*) from public.members) = 1, 'B: 가족1 구성원 안 보임');
select t.ok((select count(*) from public.messages) = 0, 'B: 가족1 한마디 안 보임');
select t.fails(format($$insert into public.messages (family_id, member_id, day, body) values (%L, %L, '2026-12-01', 'x')$$, :'fam1', :'mem_a'), 'B: 가족1에 한마디 쓰기 불가');
update public.messages set body = '해킹' where family_id = :'fam1';
select t.ok((select count(*) from public.habits) = 2, 'B: 가족1 항목 안 보임');
select t.fails(format($$insert into public.checks (family_id, habit_id, member_id, day) values (%L, %L, %L, '2026-12-02')$$, :'fam1', :'bible1', :'mem_a'), 'B: 가족1에 기록 쓰기 불가');
select t.fails(format($$insert into public.verses (family_id, day, book, chapter, verse_start, body, translation, source) values (%L, '2026-12-03', '요', 1, 1, 'x', 'x', 'x')$$, :'fam1'), 'B: 가족1에 구절 쓰기 불가');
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
select t.ok((select count(*) from public.verses) = 1, 'C: 가족 구절 보임');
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

-- ── 복구 코드 ─────────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-4000-8000-000000000003', false);
select t.ok(public.recovery_status() is null, 'C: 처음에는 복구 코드 없음');
select public.create_recovery_code() as rc_old \gset
select public.create_recovery_code() as rc_c \gset
select t.ok(:'rc_c' ~ '^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$' and :'rc_c' <> :'rc_old', 'C: 복구 코드 12자리 생성·재발급');
select t.ok(public.recovery_status() is not null, 'C: 복구 코드 상태 확인');
select t.fails($$select * from public.recovery_codes$$, 'C: 저장된 복구 코드 직접 읽기 불가');
select t.fails($$select public.recovery_hash('x')$$, 'C: 해시 함수 직접 호출 불가');
reset role;
select t.ok((select code_hash from public.recovery_codes) <> replace(:'rc_c', '-', ''), '복구 코드 원문은 저장하지 않음');
set role authenticated;
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-4000-8000-000000000005', false);
select t.ok((public.restore_member(:'rc_old')->>'error') = 'invalid_code', 'E: 재발급 전 예전 코드는 무효');
select t.ok((public.restore_member(lower(replace(:'rc_c', '-', '')))->>'ok')::boolean, 'E: 복구 코드로 딸 자리 이어받기(소문자·하이픈 없이 입력)');
select t.ok(public.my_member_id() = :'mem_c'::uuid, 'E: 이제 딸 구성원으로 인식');
select t.ok((select count(*) from public.messages where member_id = :'mem_c') = 1, 'E: 딸의 예전 한마디가 내 기록으로 보임');
update public.messages set body = '새 기기에서 수정' where member_id = :'mem_c';
select t.ok((select body from public.messages where member_id = :'mem_c') = '새 기기에서 수정', 'E: 이어받은 기록 수정 가능');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'cccccccc-0000-4000-8000-000000000003', false);
select t.ok(public.my_member_id() is null and (select count(*) from public.messages) = 0, 'C(예전 기기): 더 이상 가족 기록에 접근 불가');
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
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-4000-8000-000000000005', false);
select public.set_my_password('abcd');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', '99999999-0000-4000-8000-000000000007', false);
select t.ok((public.login_member(lower(:'code1b'), '딸', 'abcd')->>'ok')::boolean, 'G: 초대 코드 + 이름 + 비밀번호로 딸 자리에 로그인');
select t.ok(public.my_member_id() = :'mem_c'::uuid and (select count(*) from public.messages where member_id = :'mem_c') = 1, 'G: 딸의 예전 기록이 내 기록으로 보임');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'eeeeeeee-0000-4000-8000-000000000005', false);
select t.ok(public.my_member_id() is null, 'E(예전 기기): 새 기기에서 로그인하면 자리를 잃음');
reset role;

-- ── anon(로그인 전) 접근 차단 ──────────────────────────────
set role anon;
select set_config('request.jwt.claim.sub', '', false);
select t.fails($$select * from public.checks$$, 'anon: 기록 읽기 불가');
select t.fails($$select public.join_family('X', 'x', '#000000')$$, 'anon: RPC 실행 불가');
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
