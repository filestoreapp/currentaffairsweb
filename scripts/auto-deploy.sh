#!/bin/bash
# Nightly auto-deploy for psccurrentaffairs.online on Oracle.
# Pulls main if it moved, builds, restarts psc-site only after a clean build.
# Usage: auto-deploy.sh [--force]   (--force builds even if already up to date)
set -u
cd /home/ubuntu/app || exit 1
LOG=/home/ubuntu/auto-deploy.log
exec >>"$LOG" 2>&1
echo "=== $(date -Is) auto-deploy start ${1:-} ==="
exec 9>/tmp/auto-deploy.lock
if ! flock -n 9; then echo "another deploy running, skipping"; exit 0; fi

git fetch origin main || { echo "FETCH FAILED"; exit 1; }
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse origin/main)
echo "local=$LOCAL remote=$REMOTE"
if [ "$LOCAL" = "$REMOTE" ] && [ "${1:-}" != "--force" ]; then
  echo "already up to date, nothing to do"; exit 0
fi

if ! git pull --ff-only origin main; then echo "PULL FAILED (not fast-forward?)"; exit 1; fi

if git diff --name-only "$LOCAL" HEAD | grep -qx 'package-lock.json'; then
  echo "package-lock changed, running npm ci"
  npm ci || { echo "NPM CI FAILED"; exit 1; }
fi

echo "building..."
if NODE_OPTIONS=--max-old-space-size=768 npm run build; then
  echo "build ok, restarting psc-site"
  sudo systemctl restart psc-site || { echo "RESTART FAILED"; exit 1; }
else
  echo "BUILD FAILED - old version left running, no restart"
  exit 1
fi

for i in $(seq 1 30); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/ || echo 000)
  if [ "$code" = "200" ]; then echo "health ok: / -> 200 (try $i)"; echo "=== deploy done $(git rev-parse --short HEAD) ==="; exit 0; fi
  sleep 2
done
echo "HEALTH CHECK FAILED: / not 200 after restart"
exit 1
