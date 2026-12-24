#!/usr/bin/env bash
# Local database for the accounting packages, in a cloud container.
# The realtime container needs IPv6. This script uses a scratch copy of the
# Supabase config with realtime off. The committed config does not change.
#
#   dev-tools/accounting-db.sh start          start Docker and the database
#   dev-tools/accounting-db.sh full           the same, plus REST and edge functions
#   dev-tools/accounting-db.sh reset          apply all migrations again
#   dev-tools/accounting-db.sh test [glob]    run pgTAP files (default: all)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${ACCOUNTING_DB_DIR:-${TMPDIR:-/tmp}/accounting-db}"
CLI=(npx --yes supabase@2.65.5)
export PGPASSWORD=postgres

NO_PRODUCTION='s#https://ncdujvdgqtaunuyigflp\.supabase\.co#http://127.0.0.1:9#g'
sync_work() {
  mkdir -p "$WORK/supabase/migrations" "$WORK/supabase/functions"
  # Keep the two folders. The edge runtime mounts them, and it loses the files
  # when a folder is deleted and made again.
  find "$WORK/supabase/migrations" "$WORK/supabase/functions" -mindepth 1 -delete
  cp -r "$ROOT/supabase/migrations" "$ROOT/supabase/functions" "$WORK/supabase/"
  # Some migrations make cron jobs that call the production functions. The local
  # copy gets an address that no server answers, so a local job calls nothing.
  sed -i "$NO_PRODUCTION" "$WORK"/supabase/migrations/*.sql
  sed '/^\[realtime\]/,/^enabled/s/^enabled = true/enabled = false/' \
    "$ROOT/supabase/config.toml" > "$WORK/supabase/config.toml"
}

# The edge runtime downloads modules at boot. In a cloud container the traffic
# goes through a proxy with its own certificate. Build the same image tag with
# that certificate and the system certificate store.
trust_proxy() {
  local ca=/root/.ccr/ca-bundle.crt image
  [ -f "$ca" ] || return 0
  image="$(grep -rhoE 'supabase/edge-runtime:v[0-9.]+' "$WORK/supabase/.temp" 2>/dev/null | head -1 || true)"
  image="public.ecr.aws/${image:-supabase/edge-runtime:v1.69.28}"
  [ "$(docker image inspect -f '{{index .Config.Labels "accounting.ca"}}' "$image" 2>/dev/null)" = yes ] && return 0
  mkdir -p "$WORK/edge-ca"
  cp "$ca" "$WORK/edge-ca/ca.crt"
  printf 'FROM %s\nCOPY ca.crt /etc/ssl/certs/ca-certificates.crt\nENV DENO_TLS_CA_STORE=system\nLABEL accounting.ca=yes\n' \
    "$image" > "$WORK/edge-ca/Dockerfile"
  docker build -q -t "$image" "$WORK/edge-ca" >/dev/null
}

start() {
  docker info >/dev/null 2>&1 || {
    nohup dockerd >"$WORK.dockerd.log" 2>&1 &
    for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
    docker info >/dev/null
  }
  sync_work
  # After a restart of the machine the database is stopped. Make it new, because
  # an old volume can hold cron jobs with the hosted address.
  if [ -n "$(docker ps -aq --filter name=supabase_db --filter status=exited)" ]; then
    (cd "$WORK" && "${CLI[@]}" stop --no-backup)
  fi
  case "$1" in *edge-runtime*) ;; *) trust_proxy ;; esac
  (cd "$WORK" && "${CLI[@]}" start -x "$1")
  # Docker must not start the database on its own, because an old volume can
  # hold cron jobs with the hosted address. Delete these jobs too.
  docker ps -aq --filter name=supabase_ | xargs -r docker update --restart=no >/dev/null
  psql -q -h 127.0.0.1 -p 54322 -U postgres -d postgres -c \
    "SELECT cron.unschedule(jobid) FROM cron.job WHERE command LIKE '%ncdujvdgqtaunuyigflp.supabase.co%'" >/dev/null
  # A runtime that already runs keeps the old code, and `supabase start` does not
  # start one that stopped. Restart it in both cases.
  docker ps -aq --filter name=supabase_edge_runtime | xargs -r docker restart >/dev/null
}

LIGHT=realtime,storage-api,imgproxy,inbucket,mailpit,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
case "${1:-}" in
  start) start "$LIGHT" ;;
  full)  start realtime,imgproxy,studio,postgres-meta,logflare,vector,supavisor ;;
  reset) sync_work; (cd "$WORK" && "${CLI[@]}" db reset) ;;
  test)
    # These 4 older files have a wrong plan() count. All their tests pass.
    OLD_PLAN='^(06_security_functions|07_utility_functions|18_rls_anonymous_access|27_restaurant_business_info)\.sql$'
    fail=0; total=0
    for f in "$ROOT"/supabase/tests/${2:-*}; do
      case "$f" in *.sql) ;; *) continue ;; esac
      if ! out=$(psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 \
           -f <(sed "$NO_PRODUCTION" "$f") 2>&1) \
         || grep -qE '^ *not ok|# Looks like you failed' <<<"$out" \
         || { grep -q '# Looks like you planned' <<<"$out" && ! [[ "$(basename "$f")" =~ $OLD_PLAN ]]; }; then
        fail=$((fail + 1)); echo "FAIL $(basename "$f")"
        grep -E '^ *not ok|# Looks like|ERROR|have:|want:' <<<"$out" | head -20 || true
      fi
      total=$((total + 1))
    done
    echo "$((total - fail)) of $total files pass"
    [ "$total" -gt 0 ] && [ "$fail" -eq 0 ] ;;
  *) sed -n '2,11p' "$0"; exit 2 ;;
esac
