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

# Warn, never block, when the catalog shrinks sharply against what is live. A real
# shrink after a store outage is legitimate and must still publish; the point is to
# make it visible on the run, with the stores that account for it.
warn_on_shrink() {
  python3 - "$1" "$2" "${3:-dist/prices.json}" <<'PYW'
import collections, json, sys, urllib.request

candidate, published, candidate_path = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    cand = json.loads(candidate)
    pub = json.loads(published)
except Exception:
    sys.exit(0)
cand_count, pub_count = cand.get('count') or 0, pub.get('count') or 0
if not pub_count or not cand_count or cand_count >= pub_count * 0.85:
    sys.exit(0)
drop = round((pub_count - cand_count) * 100.0 / pub_count, 1)
detail = ''
try:
    with open(candidate_path, 'rb') as fh:
        cand_bundle = json.load(fh)
    with urllib.request.urlopen(pub.get('pricesUrl'), timeout=90) as resp:
        pub_bundle = json.load(resp)

    def by_store(bundle):
        counts = collections.Counter()
        for product in bundle.get('products') or []:
            for offer in product.get('offers') or []:
                counts[offer.get('store')] += 1
        return counts

    now, before = by_store(cand_bundle), by_store(pub_bundle)
    losses = sorted(((before[store] - now.get(store, 0), store) for store in before), reverse=True)
    losses = [(lost, store) for lost, store in losses if lost > 0][:3]
    if losses:
        detail = ' Largest store drops: ' + ', '.join('%s -%d offers' % (store, lost) for lost, store in losses)
except Exception as exc:
    detail = ' (per-store detail unavailable: %s)' % type(exc).__name__
print('::warning::catalog shrank %s%% (%d -> %d products) versus the published bundle; publishing anyway.%s'
      % (drop, pub_count, cand_count, detail))
PYW
}

git config user.name "price-app bot"
git config user.email "actions@users.noreply.github.com"

# The web app fetches prices.json from the site itself, so the site's copy has to be
# this run's bundle. dist/prices.json is what the release serves, but `git reset --hard`
# below restores the repo's old copy, so keep the fresh files outside the tree first.
FRESH_PRICES="$(mktemp)"
FRESH_VERSION="$(mktemp)"
cp dist/prices.json "$FRESH_PRICES"
cp dist/version.json "$FRESH_VERSION"

for i in 1 2 3 4 5 6; do
  git fetch origin "$BRANCH" --quiet
  git reset --hard "origin/$BRANCH" --quiet
  PUBLISHED="$(git show "origin/$BRANCH:data.json" 2>/dev/null || echo '{}')"
  if [ "$i" = 1 ]; then
    warn_on_shrink "$CANDIDATE" "$PUBLISHED" "$FRESH_PRICES" || true
  fi
  if ! newer_than_published "$CANDIDATE" "$PUBLISHED"; then
    echo "::warning::refusing to publish $TAG: an equal or newer bundle is already live"
    echo "  candidate: $CANDIDATE"
    echo "  published: $PUBLISHED"
    exit 0
  fi
  printf '%s' "$CANDIDATE" > data.json
  cp "$FRESH_PRICES" prices.json
  cp "$FRESH_VERSION" version.json
  git add data.json prices.json version.json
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
