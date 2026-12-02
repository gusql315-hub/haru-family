-- =====================================================================
-- 하루함께 — 가족 일상 실천 기록 / Supabase(PostgreSQL) 스키마
--
-- Supabase 대시보드 → SQL Editor 에 이 파일 전체를 붙여 넣고 한 번 실행하세요.
-- 여러 번 실행해도 안전하도록(idempotent) 작성하지 않았습니다. 새 프로젝트에 한 번만 실행하세요.
--
-- 보안 모델 요약
--   * 한 사용자(auth.users)는 하나의 가족(families)에만 속합니다.
--   * 모든 테이블에 RLS가 켜져 있고, "내 가족" 데이터만 읽을 수 있습니다.
--   * 기록(checks, workouts, messages)은 본인 것만 추가·수정·삭제할 수 있습니다.
--   * 가족 만들기·참여·나가기·초대 코드 재발급은 RPC 함수로만 가능합니다.
--   * anon(로그인 전) 역할은 어떤 테이블도 읽거나 쓸 수 없습니다.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 테이블
-- ---------------------------------------------------------------------

create table public.families (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(btrim(name)) between 1 and 40),
  invite_code  text not null unique check (invite_code ~ '^[A-Z2-9]{8}$'),
  created_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now()
);

create table public.members (
  id            uuid primary key default gen_random_uuid(),
  family_id     uuid not null references public.families(id) on delete cascade,
  user_id       uuid not null unique references auth.users(id) on delete cascade,
  display_name  text not null check (char_length(btrim(display_name)) between 1 and 20),
  color         text not null check (color ~ '^#[0-9A-Fa-f]{6}$'),
  role          text not null default 'member' check (role in ('owner', 'member')),
  created_at    timestamptz not null default now(),
  unique (family_id, id)
);

-- 항목: bible(성경 읽기), exercise(운동), check(가족이 추가한 일반 체크 항목)
create table public.habits (
  id          uuid primary key default gen_random_uuid(),
  family_id   uuid not null references public.families(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 20),
  kind        text not null check (kind in ('bible', 'exercise', 'check')),
  sort_order  integer not null default 100,
  created_at  timestamptz not null default now(),
  unique (family_id, id)
);
create unique index habits_one_bible_per_family    on public.habits (family_id) where kind = 'bible';
create unique index habits_one_exercise_per_family on public.habits (family_id) where kind = 'exercise';

-- 체크 기록 (성경 읽기 + 사용자 추가 항목). 구성원·항목·날짜당 1건.
create table public.checks (
  id          uuid primary key default gen_random_uuid(),
  family_id   uuid not null,
  habit_id    uuid not null,
  member_id   uuid not null,
  day         date not null,
  note        text check (note is null or char_length(note) <= 200),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (habit_id, member_id, day),
  foreign key (family_id, habit_id)  references public.habits (family_id, id)  on delete cascade,
  foreign key (family_id, member_id) references public.members (family_id, id) on delete cascade
);
create index checks_family_day on public.checks (family_id, day);

-- 운동 기록. 하루에 여러 건 가능.
create table public.workouts (
  id            uuid primary key default gen_random_uuid(),
  family_id     uuid not null,
  member_id     uuid not null,
  day           date not null,
  activity      text not null check (char_length(btrim(activity)) between 1 and 30),
  note          text check (note is null or char_length(note) <= 300),
  duration_min  integer check (duration_min is null or duration_min between 1 and 1440),
  reps          integer check (reps is null or reps between 1 and 100000),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (family_id, member_id) references public.members (family_id, id) on delete cascade
);
create index workouts_family_day on public.workouts (family_id, day);

-- 초대 코드 무차별 대입 방지용 시도 기록
create table public.invite_attempts (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index invite_attempts_user_time on public.invite_attempts (user_id, created_at);

-- ---------------------------------------------------------------------
-- 2. 도우미 함수 (RLS 정책에서 사용)
-- ---------------------------------------------------------------------

create or replace function public.my_family_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select m.family_id from public.members m where m.user_id = auth.uid()
$$;

create or replace function public.my_member_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select m.id from public.members m where m.user_id = auth.uid()
$$;

create or replace function public.i_am_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select m.role = 'owner' from public.members m where m.user_id = auth.uid()), false)
$$;

-- 8자리 초대 코드 (혼동되는 0,O,1,I 제외). gen_random_uuid()의 난수 바이트 사용.
create or replace function public.new_invite_code()
returns text language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- 32자 → 바이트 % 32 는 편향 없음
  b bytea;
  code text;
  idx int[] := array[0,1,2,3,4,5,9,10];  -- uuid v4에서 고정 비트가 없는 바이트
  i int;
begin
  loop
    b := uuid_send(gen_random_uuid());
    code := '';
    foreach i in array idx loop
      code := code || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select 1 from public.families f where f.invite_code = code);
  end loop;
  return code;
end $$;

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger checks_touch   before update on public.checks   for each row execute function public.touch_updated_at();
create trigger workouts_touch before update on public.workouts for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. RPC: 가족 만들기 / 참여 / 초대 코드 재발급 / 나가기 / 내보내기
-- ---------------------------------------------------------------------

create or replace function public.create_family(p_family_name text, p_display_name text, p_color text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  fid uuid;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if exists (select 1 from public.members where user_id = uid) then
    raise exception 'already_in_family';
  end if;

  insert into public.families (name, invite_code, created_by)
  values (btrim(p_family_name), public.new_invite_code(), uid)
  returning id into fid;

  insert into public.members (family_id, user_id, display_name, color, role)
  values (fid, uid, btrim(p_display_name), p_color, 'owner');

  insert into public.habits (family_id, name, kind, sort_order) values
    (fid, '성경 읽기', 'bible', 1),
    (fid, '운동', 'exercise', 2);

  return fid;
end $$;

-- 잘못된 코드는 예외 대신 결과로 돌려줍니다(시도 기록이 롤백되지 않도록).
create or replace function public.join_family(p_code text, p_display_name text, p_color text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  fid uuid;
  recent int;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if exists (select 1 from public.members where user_id = uid) then
    return jsonb_build_object('ok', false, 'error', 'already_in_family');
  end if;

  select count(*) into recent from public.invite_attempts
   where user_id = uid and created_at > now() - interval '10 minutes';
  if recent >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;
  insert into public.invite_attempts (user_id) values (uid);

  select id into fid from public.families
   where invite_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if fid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  insert into public.members (family_id, user_id, display_name, color, role)
  values (fid, uid, btrim(p_display_name), p_color, 'member');

  return jsonb_build_object('ok', true, 'family_id', fid);
end $$;

create or replace function public.regenerate_invite_code()
returns text language plpgsql security definer set search_path = '' as $$
declare
  code text;
begin
  if not public.i_am_owner() then raise exception 'owner_only'; end if;
  code := public.new_invite_code();
  update public.families set invite_code = code where id = public.my_family_id();
  return code;
end $$;

-- 나가기: 내 기록은 함께 삭제됩니다. 관리자가 나가면 가장 먼저 참여한 구성원이 관리자가 되고,
-- 마지막 구성원이 나가면 가족 공간 전체가 삭제됩니다.
create or replace function public.leave_family()
returns void language plpgsql security definer set search_path = '' as $$
declare
  me public.members;
  heir uuid;
begin
  select * into me from public.members where user_id = auth.uid();
  if me.id is null then raise exception 'not_in_family'; end if;

  delete from public.members where id = me.id;

  if me.role = 'owner' then
    select id into heir from public.members
     where family_id = me.family_id order by created_at asc limit 1;
    if heir is null then
      delete from public.families where id = me.family_id;
    else
      update public.members set role = 'owner' where id = heir;
    end if;
  end if;
end $$;

create or replace function public.remove_member(p_member_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.i_am_owner() then raise exception 'owner_only'; end if;
  if p_member_id = public.my_member_id() then raise exception 'use_leave_family'; end if;
  delete from public.members where id = p_member_id and family_id = public.my_family_id();
  if not found then raise exception 'member_not_found'; end if;
end $$;

-- ---------------------------------------------------------------------
-- 4. 권한(GRANT)과 RLS
-- ---------------------------------------------------------------------

alter table public.families        enable row level security;
alter table public.members         enable row level security;
alter table public.habits          enable row level security;
alter table public.checks          enable row level security;
alter table public.workouts        enable row level security;
alter table public.invite_attempts enable row level security;

-- Supabase 기본 권한을 걷어내고 필요한 것만 다시 부여
revoke all on public.families, public.members, public.habits, public.checks,
              public.workouts, public.invite_attempts from anon, authenticated;

grant select                              on public.families to authenticated;
grant update (name)                       on public.families to authenticated;

grant select                              on public.members  to authenticated;
grant update (display_name, color)        on public.members  to authenticated;

grant select, delete                      on public.habits   to authenticated;
grant insert (family_id, name, kind, sort_order) on public.habits to authenticated;
grant update (name, sort_order)           on public.habits   to authenticated;

grant select, delete                      on public.checks   to authenticated;
grant insert (family_id, habit_id, member_id, day, note) on public.checks to authenticated;
grant update (note)                       on public.checks   to authenticated;

grant select, delete                      on public.workouts to authenticated;
grant insert (family_id, member_id, day, activity, note, duration_min, reps) on public.workouts to authenticated;
grant update (day, activity, note, duration_min, reps) on public.workouts to authenticated;

-- invite_attempts: 클라이언트 접근 없음

-- families
create policy families_select on public.families for select to authenticated
  using (id = public.my_family_id());
create policy families_update on public.families for update to authenticated
  using (id = public.my_family_id() and public.i_am_owner())
  with check (id = public.my_family_id());

-- members
create policy members_select on public.members for select to authenticated
  using (family_id = public.my_family_id());
create policy members_update_self on public.members for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- habits
create policy habits_select on public.habits for select to authenticated
  using (family_id = public.my_family_id());
create policy habits_insert on public.habits for insert to authenticated
  with check (family_id = public.my_family_id() and kind = 'check');
create policy habits_update on public.habits for update to authenticated
  using (family_id = public.my_family_id())
  with check (family_id = public.my_family_id());
create policy habits_delete on public.habits for delete to authenticated
  using (family_id = public.my_family_id() and kind = 'check');

-- checks: 가족 모두 읽기, 본인 것만 쓰기
create policy checks_select on public.checks for select to authenticated
  using (family_id = public.my_family_id());
create policy checks_insert on public.checks for insert to authenticated
  with check (family_id = public.my_family_id() and member_id = public.my_member_id()
              and exists (select 1 from public.habits h
                           where h.id = habit_id and h.family_id = public.my_family_id()
                             and h.kind <> 'exercise'));
create policy checks_update on public.checks for update to authenticated
  using (member_id = public.my_member_id())
  with check (member_id = public.my_member_id());
create policy checks_delete on public.checks for delete to authenticated
  using (member_id = public.my_member_id());

-- workouts: 가족 모두 읽기, 본인 것만 쓰기
create policy workouts_select on public.workouts for select to authenticated
  using (family_id = public.my_family_id());
create policy workouts_insert on public.workouts for insert to authenticated
  with check (family_id = public.my_family_id() and member_id = public.my_member_id());
create policy workouts_update on public.workouts for update to authenticated
  using (member_id = public.my_member_id())
  with check (member_id = public.my_member_id());
create policy workouts_delete on public.workouts for delete to authenticated
  using (member_id = public.my_member_id());

-- 함수 실행 권한
revoke execute on function public.my_family_id(), public.my_member_id(), public.i_am_owner(),
  public.new_invite_code(), public.create_family(text, text, text), public.join_family(text, text, text),
  public.regenerate_invite_code(), public.leave_family(), public.remove_member(uuid)
  from public, anon;
grant execute on function public.my_family_id(), public.my_member_id(), public.i_am_owner(),
  public.create_family(text, text, text), public.join_family(text, text, text),
  public.regenerate_invite_code(), public.leave_family(), public.remove_member(uuid)
  to authenticated;

-- ---------------------------------------------------------------------
-- 5. 실시간 반영 (Supabase Realtime)
--    RLS가 적용되므로 각 사용자는 자기 가족의 변경만 받습니다.
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table
  public.checks, public.workouts, public.habits, public.members, public.families;

-- ---------------------------------------------------------------------
-- 6. 가족에게 한마디 (messages)
--    날짜별로 가족에게 짧은 말을 남깁니다. 가족 모두 읽고, 쓴 사람만 고치거나 지울 수 있습니다.
--    이미 위 1~5를 실행한 프로젝트라면 이 6번 부분만 따로 실행하면 됩니다.
-- ---------------------------------------------------------------------
create table public.messages (
  id          uuid primary key default gen_random_uuid(),
  family_id   uuid not null,
  member_id   uuid not null,
  day         date not null,
  body        text not null check (char_length(btrim(body)) between 1 and 300),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (family_id, member_id) references public.members (family_id, id) on delete cascade
);
create index messages_family_day on public.messages (family_id, day);
create trigger messages_touch before update on public.messages for each row execute function public.touch_updated_at();

alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
grant select, delete            on public.messages to authenticated;
grant insert (family_id, member_id, day, body) on public.messages to authenticated;
grant update (body)             on public.messages to authenticated;

create policy messages_select on public.messages for select to authenticated
  using (family_id = public.my_family_id());
create policy messages_insert on public.messages for insert to authenticated
  with check (family_id = public.my_family_id() and member_id = public.my_member_id());
create policy messages_update on public.messages for update to authenticated
  using (member_id = public.my_member_id())
  with check (member_id = public.my_member_id());
create policy messages_delete on public.messages for delete to authenticated
  using (member_id = public.my_member_id());

alter publication supabase_realtime add table public.messages;

-- ---------------------------------------------------------------------
-- 7. 같은 이름 막기
--    이미 위 1~6을 실행한 프로젝트라면 이 7번 부분만 따로 실행하면 됩니다.
-- ---------------------------------------------------------------------

-- 한 가족 안에서 같은 이름(앞뒤 공백·영문 대소문자 무시)은 한 명만
create unique index members_family_name_unique on public.members (family_id, lower(btrim(display_name)));

-- 참여할 때 같은 이름이 있으면 알려 줍니다(위 3번 join_family를 대체).
create or replace function public.join_family(p_code text, p_display_name text, p_color text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  fid uuid;
  recent int;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if exists (select 1 from public.members where user_id = uid) then
    return jsonb_build_object('ok', false, 'error', 'already_in_family');
  end if;

  select count(*) into recent from public.invite_attempts
   where user_id = uid and created_at > now() - interval '10 minutes';
  if recent >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;
  insert into public.invite_attempts (user_id) values (uid);

  select id into fid from public.families
   where invite_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if fid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  if exists (select 1 from public.members
              where family_id = fid and lower(btrim(display_name)) = lower(btrim(p_display_name))) then
    return jsonb_build_object('ok', false, 'error', 'name_taken');
  end if;

  insert into public.members (family_id, user_id, display_name, color, role)
  values (fid, uid, btrim(p_display_name), p_color, 'member');

  return jsonb_build_object('ok', true, 'family_id', fid);
end $$;

-- ---------------------------------------------------------------------
-- 8. 이름 + 비밀번호로 다른 기기에서 들어오기
--    비밀번호는 bcrypt 해시(pgcrypto)로만 보관합니다. 클라이언트는 이 테이블들에 접근할 수 없습니다.
--    이미 위 1~7을 실행한 프로젝트라면 이 8번 부분만 따로 실행하면 됩니다.
-- ---------------------------------------------------------------------
create extension if not exists pgcrypto with schema extensions;

create table public.member_passwords (
  member_id   uuid primary key references public.members(id) on delete cascade,
  pw_hash     text not null,
  updated_at  timestamptz not null default now()
);
-- 구성원별 로그인 실패 기록(비밀번호 맞히기 방지)
create table public.login_failures (
  id          bigint generated always as identity primary key,
  member_id   uuid not null references public.members(id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index login_failures_member_time on public.login_failures (member_id, created_at);

alter table public.member_passwords enable row level security;
alter table public.login_failures   enable row level security;
revoke all on public.member_passwords, public.login_failures from anon, authenticated;

-- 내 비밀번호 정하기/바꾸기 (4~64자)
create or replace function public.set_my_password(p_password text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  mid uuid := public.my_member_id();
begin
  if mid is null then raise exception 'not_in_family'; end if;
  if p_password is null or char_length(p_password) not between 4 and 64 then
    raise exception 'password_length';
  end if;
  insert into public.member_passwords (member_id, pw_hash)
  values (mid, extensions.crypt(p_password, extensions.gen_salt('bf', 10)))
  on conflict (member_id) do update set pw_hash = excluded.pw_hash, updated_at = now();
  delete from public.login_failures where member_id = mid;
end $$;

create or replace function public.has_password()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.member_passwords p where p.member_id = public.my_member_id())
$$;

-- 다른 기기에서 들어오기: 초대 코드 + 이름 + 비밀번호.
-- 성공하면 그 구성원 자리가 이 기기로 옮겨지고, 예전 기기는 자리를 잃습니다.
-- 실패는 예외 대신 결과로 돌려줍니다(실패 기록이 롤백되지 않도록).
create or replace function public.login_member(p_code text, p_name text, p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  fid uuid;
  mid uuid;
  hash text;
  recent int;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if exists (select 1 from public.members where user_id = uid) then
    return jsonb_build_object('ok', false, 'error', 'already_in_family');
  end if;

  -- 이 기기의 시도 횟수 제한(초대 코드 시도와 합산)
  select count(*) into recent from public.invite_attempts
   where user_id = uid and created_at > now() - interval '10 minutes';
  if recent >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;
  insert into public.invite_attempts (user_id) values (uid);

  select id into fid from public.families
   where invite_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if fid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  select m.id, p.pw_hash into mid, hash
    from public.members m left join public.member_passwords p on p.member_id = m.id
   where m.family_id = fid and lower(btrim(m.display_name)) = lower(btrim(coalesce(p_name, '')));
  if mid is null then
    return jsonb_build_object('ok', false, 'error', 'wrong_login');
  end if;
  if hash is null then
    return jsonb_build_object('ok', false, 'error', 'no_password');
  end if;

  -- 구성원별 잠금: 15분 안에 5번 틀리면 잠시 막음(기기를 바꿔 가며 맞히기 방지)
  select count(*) into recent from public.login_failures
   where member_id = mid and created_at > now() - interval '15 minutes';
  if recent >= 5 then
    return jsonb_build_object('ok', false, 'error', 'locked');
  end if;

  if extensions.crypt(coalesce(p_password, ''), hash) <> hash then
    insert into public.login_failures (member_id) values (mid);
    return jsonb_build_object('ok', false, 'error', 'wrong_login');
  end if;

  delete from public.login_failures where member_id = mid;
  update public.members set user_id = uid where id = mid;
  return jsonb_build_object('ok', true, 'family_id', fid);
end $$;

revoke execute on function public.set_my_password(text), public.has_password(), public.login_member(text, text, text)
  from public, anon;
grant execute on function public.set_my_password(text), public.has_password(), public.login_member(text, text, text)
  to authenticated;

-- ---------------------------------------------------------------------
-- 9. 항목 아이콘
--    항목마다 아이콘을 고릅니다(앱의 public/js/icons.js 목록과 같아야 함).
--    비어 있으면 앱이 종류별 기본 아이콘(성경 읽기=bible, 운동=dumbbell, 그 밖=check)을 씁니다.
--    이미 위 1~8을 실행한 프로젝트라면 이 9번 부분만 따로 실행하면 됩니다.
-- ---------------------------------------------------------------------
alter table public.habits add column icon text
  check (icon is null or icon in ('bible', 'dumbbell', 'walk', 'book', 'water', 'pencil', 'heart', 'pill', 'moon', 'sun', 'apple', 'check'));
update public.habits set icon = 'bible'    where kind = 'bible'    and icon is null;
update public.habits set icon = 'dumbbell' where kind = 'exercise' and icon is null;
grant insert (icon), update (icon) on public.habits to authenticated;

-- 새 가족의 기본 항목에 기본 아이콘을 넣습니다(위 3번 create_family를 대체).
create or replace function public.create_family(p_family_name text, p_display_name text, p_color text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  fid uuid;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if exists (select 1 from public.members where user_id = uid) then
    raise exception 'already_in_family';
  end if;

  insert into public.families (name, invite_code, created_by)
  values (btrim(p_family_name), public.new_invite_code(), uid)
  returning id into fid;

  insert into public.members (family_id, user_id, display_name, color, role)
  values (fid, uid, btrim(p_display_name), p_color, 'owner');

  insert into public.habits (family_id, name, kind, sort_order, icon) values
    (fid, '성경 읽기', 'bible', 1, 'bible'),
    (fid, '운동', 'exercise', 2, 'dumbbell');

  return fid;
end $$;

-- ---------------------------------------------------------------------
-- 10. 예전 기능 정리
--     이전 버전에서 쓰던 '오늘의 말씀'(verses)과 '복구 코드'(recovery_codes)를 지웁니다.
--     새 프로젝트에는 처음부터 없으므로 아무 일도 하지 않습니다.
-- ---------------------------------------------------------------------
drop function if exists public.restore_member(text);
drop function if exists public.create_recovery_code();
drop function if exists public.recovery_status();
drop function if exists public.recovery_hash(text);
drop table if exists public.recovery_codes;
drop table if exists public.verses;
drop function if exists public.verses_set_creator();

-- ---------------------------------------------------------------------
-- 11. 관리자 비밀번호 초기화
--     관리자가 구성원의 비밀번호를 지우고 6자리 임시 비밀번호(24시간 유효)를 받습니다.
--     임시 비밀번호로 들어오면 새 비밀번호를 정해야 하고, 그 전까지 당사자 화면에 안내가 보입니다.
-- ---------------------------------------------------------------------
alter table public.member_passwords
  add column must_change boolean not null default false,
  add column reset_at timestamptz;

create or replace function public.admin_reset_password(p_member_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  b bytea := uuid_send(gen_random_uuid());
  pairs int[] := array[0,2,4,9,11,13];  -- uuid v4에서 고정 비트가 없는 바이트 두 개씩
  code text := '';
  i int;
begin
  if not public.i_am_owner() then raise exception 'owner_only'; end if;
  if p_member_id = public.my_member_id() then raise exception 'use_own_password'; end if;
  if not exists (select 1 from public.members where id = p_member_id and family_id = public.my_family_id()) then
    raise exception 'member_not_found';
  end if;
  foreach i in array pairs loop
    code := code || ((get_byte(b, i) * 256 + get_byte(b, i + 1)) % 10)::text;
  end loop;
  insert into public.member_passwords (member_id, pw_hash, must_change, reset_at)
  values (p_member_id, extensions.crypt(code, extensions.gen_salt('bf', 10)), true, now())
  on conflict (member_id) do update
    set pw_hash = excluded.pw_hash, must_change = true, reset_at = now(), updated_at = now();
  delete from public.login_failures where member_id = p_member_id;
  return code;
end $$;

-- 내 비밀번호 상태: 정했는지, 관리자가 초기화해서 새로 정해야 하는지
create or replace function public.password_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'has_password', p.member_id is not null,
    'must_change', coalesce(p.must_change, false),
    'reset_at', p.reset_at)
  from (select public.my_member_id() as mid) me
  left join public.member_passwords p on p.member_id = me.mid
$$;

-- 새 비밀번호를 정하면 초기화 표시를 지웁니다(위 8번 set_my_password를 대체).
create or replace function public.set_my_password(p_password text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  mid uuid := public.my_member_id();
begin
  if mid is null then raise exception 'not_in_family'; end if;
  if p_password is null or char_length(p_password) not between 4 and 64 then
    raise exception 'password_length';
  end if;
  insert into public.member_passwords (member_id, pw_hash)
  values (mid, extensions.crypt(p_password, extensions.gen_salt('bf', 10)))
  on conflict (member_id) do update
    set pw_hash = excluded.pw_hash, must_change = false, reset_at = null, updated_at = now();
  delete from public.login_failures where member_id = mid;
end $$;

-- 임시 비밀번호는 24시간만 쓸 수 있습니다(위 8번 login_member를 대체).
create or replace function public.login_member(p_code text, p_name text, p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  fid uuid;
  mid uuid;
  pw public.member_passwords;
  recent int;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if exists (select 1 from public.members where user_id = uid) then
    return jsonb_build_object('ok', false, 'error', 'already_in_family');
  end if;

  -- 이 기기의 시도 횟수 제한(초대 코드 시도와 합산)
  select count(*) into recent from public.invite_attempts
   where user_id = uid and created_at > now() - interval '10 minutes';
  if recent >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  end if;
  insert into public.invite_attempts (user_id) values (uid);

  select id into fid from public.families
   where invite_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if fid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_code');
  end if;

  select m.id into mid from public.members m
   where m.family_id = fid and lower(btrim(m.display_name)) = lower(btrim(coalesce(p_name, '')));
  if mid is null then
    return jsonb_build_object('ok', false, 'error', 'wrong_login');
  end if;
  select * into pw from public.member_passwords where member_id = mid;
  if pw.member_id is null then
    return jsonb_build_object('ok', false, 'error', 'no_password');
  end if;

  -- 구성원별 잠금: 15분 안에 5번 틀리면 잠시 막음(기기를 바꿔 가며 맞히기 방지)
  select count(*) into recent from public.login_failures
   where member_id = mid and created_at > now() - interval '15 minutes';
  if recent >= 5 then
    return jsonb_build_object('ok', false, 'error', 'locked');
  end if;

  if extensions.crypt(coalesce(p_password, ''), pw.pw_hash) <> pw.pw_hash then
    insert into public.login_failures (member_id) values (mid);
    return jsonb_build_object('ok', false, 'error', 'wrong_login');
  end if;
  if pw.must_change and pw.reset_at < now() - interval '24 hours' then
    return jsonb_build_object('ok', false, 'error', 'temp_expired');
  end if;

  delete from public.login_failures where member_id = mid;
  update public.members set user_id = uid where id = mid;
  return jsonb_build_object('ok', true, 'family_id', fid, 'must_change', pw.must_change);
end $$;

revoke execute on function public.admin_reset_password(uuid), public.password_status() from public, anon;
grant execute on function public.admin_reset_password(uuid), public.password_status() to authenticated;

-- ---------------------------------------------------------------------
-- 12. 빈 계정 자동 정리
--     링크만 열고 참여하지 않았거나, 다른 기기로 옮겨 가서 남은 익명 계정은
--     30일이 지나면 매일 새벽 한 번 지웁니다. 가족 구성원인 계정은 절대 지우지 않습니다.
-- ---------------------------------------------------------------------
create or replace function public.cleanup_empty_anonymous_users()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  n int;
begin
  delete from auth.users u
   where u.is_anonymous
     and coalesce(u.last_sign_in_at, u.created_at) < now() - interval '30 days'
     and not exists (select 1 from public.members m where m.user_id = u.id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.cleanup_empty_anonymous_users() from public, anon, authenticated;

-- pg_cron이 있는 곳(Supabase)에서만 예약합니다. 한국 시간 새벽 4시 17분(UTC 19:17).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('haru-cleanup-empty-anon-users', '17 19 * * *', 'select public.cleanup_empty_anonymous_users()');
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 13. 연속 기록(🔥)
--     구성원·항목별로 p_day까지 며칠 연속 했는지 돌려줍니다. 우리 가족 기록만 계산합니다.
--     그날 아직 안 했더라도 전날까지 이어진 기록은 돌려주고(done_on_day = false), 끊긴 기록은 돌려주지 않습니다.
-- ---------------------------------------------------------------------
create or replace function public.family_streaks(p_day date)
returns table (member_id uuid, habit_id uuid, streak integer, done_on_day boolean)
language sql stable security definer set search_path = '' as $$
  with fam as (select public.my_family_id() as fid),
  done as (
    select c.member_id as mid, c.habit_id as hid, c.day as d
      from public.checks c join fam on c.family_id = fam.fid
     where c.day <= p_day
    union
    select w.member_id, h.id, w.day
      from public.workouts w
      join fam on w.family_id = fam.fid
      join public.habits h on h.family_id = w.family_id and h.kind = 'exercise'
     where w.day <= p_day
  ),
  numbered as (
    select mid, hid, d, d - (row_number() over (partition by mid, hid order by d))::int as grp from done
  ),
  runs as (
    select mid, hid, max(d) as last_day, count(*)::int as len from numbered group by mid, hid, grp
  )
  select r.mid, r.hid, r.len, r.last_day = p_day from runs r where r.last_day >= p_day - 1
$$;
revoke execute on function public.family_streaks(date) from public, anon;
grant execute on function public.family_streaks(date) to authenticated;
