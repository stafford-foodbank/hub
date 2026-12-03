#!/bin/bash
# Start a throwaway local Postgres 16, load the stub + all migrations, run the tests.
set -e
U=$(id -u postgres >/dev/null 2>&1 && echo postgres || echo pgtest)
D=/tmp/pgdata
if [ ! -d $D ]; then mkdir -p $D; chown $U $D; su $U -s /bin/bash -c "/usr/lib/postgresql/16/bin/initdb -D $D -U postgres -A trust >/dev/null"; fi
if ! psql -h /tmp -p 5544 -U postgres -tAc "select 1" >/dev/null 2>&1; then
  rm -f $D/postmaster.pid
  su $U -s /bin/bash -c "/usr/lib/postgresql/16/bin/pg_ctl -D $D -o '-p 5544 -k /tmp' -l /tmp/pg.log start >/dev/null"
  sleep 3
fi
cd "$(dirname "$0")/.."
psql -h /tmp -p 5544 -U postgres -q -c "drop database if exists hub" -c "create database hub"
for f in tests/supabase_stub.sql supabase/migrations/0*.sql; do psql -h /tmp -p 5544 -U postgres -d hub -v ON_ERROR_STOP=1 -q -f "$f"; done
python3 tests/run_tests.py
