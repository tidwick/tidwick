#!/bin/sh
# The button's deploy command (`npm run deploy`): remote migrations by binding DB, then the Worker. Only
# `wrangler deploy` creates the database, so on an account that has none yet it deploys once first. Workers Builds runs
# the same command for the demo with CLOUDFLARE_ENV=demo, which wrangler reads as --env demo in all three calls.
set -eu
if ! out=$(wrangler d1 migrations list DB --remote 2>&1); then
  case $out in
    *"Couldn't find a D1 DB named"*|*"Couldn't find an auto-provisioned D1 DB"*) wrangler deploy ;;
    *) printf '%s\n' "$out" >&2; exit 1 ;;
  esac
fi
wrangler d1 migrations apply DB --remote
wrangler deploy
