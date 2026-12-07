#!/usr/bin/env bash
# Publish the whole site as ONE commit on the gh-pages branch.
#
# Why: the browser app fetches prices.json from the site itself, so the app files and the
# price file have to ship together. Committing prices.json to main put a 23 MB blob in
# history on every data run (twice a day), which would hit GitHub's limits within weeks and
# stop publishing altogether. Pages serves from gh-pages, and every publish replaces that
# branch with a single parentless commit, so history stays one commit deep and old price
# blobs become collectable.
#
# App files always come from main. Data files (data.json, prices.json, version.json,
# latest.json) come from the last publish, unless this run brings fresh ones in dist/.
#
# Usage: bash scripts/publish-site.sh <tag> [dist-dir]
set -uo pipefail

TAG="${1:?usage: publish-site.sh <tag> [dist-dir]}"
DIST="${2:-dist}"
# Absolute, because this script changes directory into a temp worktree: a relative dist
# path silently pointed at the wrong place and published the previous data files instead
# of this run's (2026-12-07 21:03). If the directory does not exist, publish no data.
DIST="$(cd "$DIST" 2>/dev/null && pwd)" || DIST=""
if [ -n "$DIST" ]; then echo "data dir: $DIST"; else echo "data dir: none (app files only)"; fi
SITE_BRANCH="${SITE_BRANCH:-gh-pages}"
REPO_URL="${SITE_REMOTE:-}"
if [ -z "$REPO_URL" ]; then
  TOKEN="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
  if [ -z "$TOKEN" ]; then
    echo "::error::no token to push the site branch (set GH_TOKEN from secrets.GITHUB_TOKEN)"
    exit 1
  fi
  REPO_URL="https://x-access-token:${TOKEN}@github.com/${GITHUB_REPOSITORY:-heem07/price-app}.git"
fi
DATA_FILES="data.json prices.json version.json latest.json"

WORK="$(mktemp -d)"
KEEP="$(mktemp -d)"
cleanup() { rm -rf "$WORK" "$KEEP"; }
trap cleanup EXIT

git init -q "$WORK"
cd "$WORK" || exit 1
git config user.name "price-app bot"
git config user.email "actions@users.noreply.github.com"
git remote add origin "$REPO_URL"

LIVE=""
if git fetch --depth 1 origin "$SITE_BRANCH" --quiet 2>/dev/null; then
  git checkout -q FETCH_HEAD -- . 2>/dev/null || true
  for f in $DATA_FILES; do [ -f "$f" ] && cp "$f" "$KEEP/$f"; done
  LIVE="$(cat "$KEEP/data.json" 2>/dev/null || echo '{}')"
fi

CANDIDATE=""
[ -n "$DIST" ] && [ -f "$DIST/data.json" ] && CANDIDATE="$(cat "$DIST/data.json")"

if [ -n "$CANDIDATE" ]; then
  python3 - "$CANDIDATE" "$LIVE" <<'PY' || exit 0
import json, sys
def version(raw):
    try: return (json.loads(raw) or {}).get('dataVersion') or ''
    except Exception: return ''
candidate, published = version(sys.argv[1]), version(sys.argv[2])
if not candidate:
    print('::error::candidate manifest has no dataVersion'); sys.exit(1)
if candidate > published:
    sys.exit(0)
print('::warning::refusing to publish %s: %s is already live' % (candidate, published or '(none)'))
sys.exit(1)
PY
fi

find "${WORK:?}" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
git fetch --depth 1 origin main --quiet || { echo "::error::cannot fetch main"; exit 1; }
git checkout -q FETCH_HEAD -- . || { echo "::error::cannot read main tree"; exit 1; }

for f in $DATA_FILES; do [ -f "$KEEP/$f" ] && cp "$KEEP/$f" "$f"; done
for f in $DATA_FILES; do [ -n "$DIST" ] && [ -f "$DIST/$f" ] && cp "$DIST/$f" "$f"; done

git checkout -q --orphan site-new 2>/dev/null || true
git add -A
git commit -q -m "site $TAG" || { echo "::error::nothing to publish"; exit 1; }

for i in 1 2 3 4 5; do
  if git push -q -f origin "HEAD:$SITE_BRANCH"; then
    echo "published site $TAG on attempt $i"
    exit 0
  fi
  echo "push attempt $i failed, retrying"
  sleep 5
done
echo "::error::site not published after 5 attempts"
exit 1
