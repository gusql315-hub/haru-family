#!/usr/bin/env bash
# 임시 PostgreSQL 인스턴스를 띄워 supabase/schema.sql 과 RLS 정책을 검증합니다.
# 필요: PostgreSQL 15+ (initdb, pg_ctl, psql)
set -euo pipefail
cd "$(dirname "$0")/.."

PGBIN="${PGBIN:-$(dirname "$(command -v pg_ctl 2>/dev/null || ls /usr/lib/postgresql/*/bin/pg_ctl | tail -1)")}"
TMP="$(mktemp -d)"
PORT="${PGPORT_TEST:-54329}"
RUNAS=()
if [ "$(id -u)" = "0" ]; then
  # initdb는 root로 실행할 수 없으므로 postgres 사용자로 실행
  chown -R postgres "$TMP"
  RUNAS=(su postgres -s /bin/bash -c)
fi
run() { if [ ${#RUNAS[@]} -gt 0 ]; then "${RUNAS[@]}" "$*"; else bash -c "$*"; fi; }

cleanup() { run "$PGBIN/pg_ctl -D $TMP/data -m immediate stop" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

run "$PGBIN/initdb -D $TMP/data -U postgres --locale=C.UTF-8 -E UTF8" >/dev/null
run "$PGBIN/pg_ctl -D $TMP/data -o '-p $PORT -k $TMP -c listen_addresses=' -l $TMP/log -w start" >/dev/null

PSQL=("$PGBIN/psql" -h "$TMP" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -t -o /dev/null)
"${PSQL[@]}" -f tests/sql/supabase_stub.sql
"${PSQL[@]}" -f supabase/schema.sql
"${PSQL[@]}" -f tests/sql/rls_test.sql 2>&1 | sed 's/^psql:[^ ]* NOTICE:  /  /'
