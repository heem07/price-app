#!/usr/bin/env bash
# Publish data.json, the pointer the phone app reads, and only ever move it forward.
#
# Why this exists: two data runs can overlap (a scheduled one and a manual one). The
# old loop rebased on a changed data.json, the rebase conflicted, and it gave up
# silently, leaving the app on an older bundle. Simply retrying harder is not enough:
# if the older crawl finishes last it would still overwrite a newer pointer. So every
# attempt re-reads main and refuses a candidate whose dataVersion is not strictly
# newer than the one already published.
#
# Usage: bash scripts/publish-manifest.sh <tag> [branch]
set -uo pipefail

TAG="${1:?usage: publish-manifest.sh <tag> [branch]}"
BRANCH="${2:-main}"

if [ ! -s data.json ]; then
  echo "::error::data.json candidate missing"
  exit 1
fi

CANDIDATE="$(cat data.json)"

# Exit 0 when the candidate is strictly newer than what main already publishes.
newer_than_published() {
  python3 - "$1" "$2" <<'PY'
import json, sys

def version(raw):
    try:
        return (json.loads(raw) or {}).get('dataVersion') or ''
    except Exception:
        return ''

candidate, published = version(sys.argv[1]), version(sys.argv[2])
if not candidate:
    print('candidate manifest has no dataVersion', file=sys.stderr)
    sys.exit(1)
# dataVersion is an ISO-8601 UTC stamp, so string order is time order.
if candidate > published:
    sys.exit(0)
print('candidate %s is not newer than published %s' % (candidate, published or '(none)'),
      file=sys.stderr)
sys.exit(1)
PY
}

git config user.name "price-app bot"
git config user.email "actions@users.noreply.github.com"

for i in 1 2 3 4 5 6; do
  git fetch origin "$BRANCH" --quiet
  git reset --hard "origin/$BRANCH" --quiet
  PUBLISHED="$(git show "origin/$BRANCH:data.json" 2>/dev/null || echo '{}')"
  if ! newer_than_published "$CANDIDATE" "$PUBLISHED"; then
    echo "::warning::refusing to publish $TAG: an equal or newer bundle is already live"
    echo "  candidate: $CANDIDATE"
    echo "  published: $PUBLISHED"
    exit 0
  fi
  printf '%s' "$CANDIDATE" > data.json
  git add data.json
  git commit -m "data manifest $TAG" --quiet
  if git push --quiet origin "HEAD:$BRANCH"; then
    echo "published $TAG on attempt $i"
    exit 0
  fi
  echo "push attempt $i failed, retrying"
  sleep 5
done

echo "::error::manifest not published after 6 attempts"
exit 1
