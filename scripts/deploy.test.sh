#!/usr/bin/env bash
# Proves deploy.sh with a stub `wrangler` on PATH that logs its arguments: with no database yet it deploys, migrates,
# deploys; with one it migrates, deploys; any other list error, or a failed migration, exits 1 and deploys nothing.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
cat > "$work/bin/wrangler" <<'STUB'
#!/bin/sh
echo "$*" >> "$STUB_LOG"
case $1$2$3 in
  d1migrationsapply) [ "${STUB_APPLY:-ok}" = ok ] || { echo "migration failed" >&2; exit 1; } ;;
  d1migrationslist) case $STUB_LIST in
    missing) echo "Couldn't find a D1 DB named 'tidwick' (bound as 'DB') in the API" >&2; exit 1 ;;
    config) echo "Couldn't find a D1 DB with name or binding 'DB' in your config or the API" >&2; exit 1 ;;
    error) echo "Authentication error [code: 10000]" >&2; exit 1 ;;
  esac ;;
esac
STUB
chmod +x "$work/bin/wrangler"
export PATH="$work/bin:$PATH" STUB_LOG="$work/log.txt"
fail() { echo "FAIL deploy self-test: $1; fix scripts/deploy.sh"; [ ! -f "$work/out.txt" ] || cat "$work/out.txt"; exit 1; }
run() { # list state
  : > "$STUB_LOG"
  STUB_LIST="$1" STUB_APPLY="${2:-ok}" sh "$repo/scripts/deploy.sh" > "$work/out.txt" 2>&1 && return 0 || return 1
}
calls() { tr '\n' ';' < "$STUB_LOG"; }
list='d1 migrations list DB --remote;'
apply='d1 migrations apply DB --remote;'

run missing || fail 'a first deploy with no database must succeed'
[ "$(calls)" = "${list}deploy;${apply}deploy;" ] || fail "no database: expected deploy, migrate, deploy, got $(calls)"
run present || fail 'a deploy with a database must succeed'
[ "$(calls)" = "${list}${apply}deploy;" ] || fail "database present: expected migrate, deploy, got $(calls)"
run error && fail 'any other list error must fail'
[ "$(calls)" = "${list}" ] || fail "other error: expected no deploy, got $(calls)"
grep -q 'Authentication error' "$work/out.txt" || fail 'the list error is not shown'
run config && fail 'a config-level not-found must fail, not deploy'
[ "$(calls)" = "${list}" ] || fail "config not found: expected no deploy, got $(calls)"
run present failing && fail 'a failed migration must fail'
[ "$(calls)" = "${list}${apply}" ] || fail "failed migration: expected no deploy, got $(calls)"
echo "PASS deploy self-test: no database deploys, migrates, deploys; a database migrates, deploys; any other error or a failed migration stops"
