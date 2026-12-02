-- 로컬 PostgreSQL에서 schema.sql을 검증하기 위한 Supabase 최소 흉내
-- (auth 스키마, auth.uid(), anon/authenticated 역할, 기본 권한, realtime publication)
create role anon nologin;
create role authenticated nologin;

create schema auth;
create table auth.users (id uuid primary key, email text, is_anonymous boolean not null default false,
  created_at timestamptz not null default now(), last_sign_in_at timestamptz);
grant usage on schema auth to anon, authenticated;

create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant execute on function auth.uid() to anon, authenticated;

grant usage on schema public to anon, authenticated;
-- Supabase는 public 스키마의 새 테이블·함수에 anon/authenticated 권한을 기본 부여합니다.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;

create publication supabase_realtime;

-- Supabase는 pgcrypto를 extensions 스키마에 설치해 둡니다.
create schema extensions;
create extension pgcrypto with schema extensions;
