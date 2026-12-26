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
DATA_FILES="data.json prices.json home.json version.json latest.json status.json drops.json"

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
  # The index folder is not a data file, but an app-only publish (the android build)
  # used to wipe it and leave the app with no search index at all (2026-12-17 07:01).
  [ -d index ] && cp -r index "$KEEP/index"
  LIVE="$(cat "$KEEP/data.json" 2>/dev/null || echo '{}')"
fi

# status.json is carried forward, not replaced: a shelf that failed yesterday keeps showing
# until a run crawls that store cleanly. The run names the stores it crawled in `touched`,
# and their old failures are dropped before this run's are added. The app also ignores
# anything older than 36 hours, so a dead entry cannot live forever.
if [ -n "$DIST" ] && [ -f "$DIST/status.json" ] && [ -f "$KEEP/status.json" ]; then
  node -e 'const fs=require("fs");const nw=process.argv[1],old=process.argv[2];
try{
 const a=JSON.parse(fs.readFileSync(nw,"utf8"));
 const b=JSON.parse(fs.readFileSync(old,"utf8"));
 const f=Object.assign({},(b&&b.failures)||{});
 for(const st of (a&&a.touched)||[]) for(const k of Object.keys(f)) if(k.split("|")[0]===st) delete f[k];
 for(const k of Object.keys((a&&a.failures)||{})) f[k]=a.failures[k];
 a.failures=f;
 fs.writeFileSync(nw,JSON.stringify(a,null,1));
 console.log("status.json merged: "+Object.keys(f).length+" failing shelves");
}catch(e){console.log("status merge skipped: "+e.message);process.exit(0);}' "$DIST/status.json" "$KEEP/status.json" || true
fi

CANDIDATE=""
[ -n "$DIST" ] && [ -f "$DIST/data.json" ] && CANDIDATE="$(cat "$DIST/data.json")"

if [ -n "$CANDIDATE" ]; then
  python3 - "$CANDIDATE" "$LIVE" <<'PY'
import json, sys
def version(raw):
    try: return (json.loads(raw) or {}).get('dataVersion') or ''
    except Exception: return ''
candidate, published = version(sys.argv[1]), version(sys.argv[2])
if not candidate:
    print('::error::candidate manifest has no dataVersion'); sys.exit(3)
if candidate > published:
    sys.exit(0)
if candidate == published:
    # Same data, but the app files may have changed, so publish anyway: the commit is
    # idempotent and the branch stays one commit deep.
    print('::warning::data is unchanged (%s); publishing app files only' % candidate); sys.exit(0)
print('::error::refusing to publish %s: %s is already live, data would go backwards' % (candidate, published))
sys.exit(3)
PY
  rc=$?
  if [ "$rc" -ne 0 ]; then exit 1; fi
fi

find "${WORK:?}" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
git fetch --depth 1 origin main --quiet || { echo "::error::cannot fetch main"; exit 1; }
git checkout -q FETCH_HEAD -- . || { echo "::error::cannot read main tree"; exit 1; }

# home.json is derived from the MERGED catalogue, so it is built here and not in
# publish.js: publish runs before the merge, and the merged catalogue is the truth the
# app counts and shelves must agree with. Built for both a full run and a restamp.
if [ -n "$DIST" ] && [ -f "$DIST/prices.json" ]; then
  node -e '
    const fs = require("fs"), path = require("path");
    const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const HOME = ["sm", "cl", "pc", "fv"];
    const lowOf = (p) => { let lo = null; for (const o of p.o || []) if (typeof o.p === "number" && (lo === null || o.p < lo)) lo = o.p; return lo; };
    const highOf = (p) => { let hi = null; for (const o of p.o || []) if (typeof o.p === "number" && (hi === null || o.p > hi)) hi = o.p; return hi; };
    const saveOf = (p) => { const lo = lowOf(p), hi = highOf(p); return (lo !== null && hi !== null && hi > lo) ? hi - lo : 0; };
    // The first screen is what the phone downloads before it can show anything, so it
    // stays small: the comparison pool is capped to the biggest verified savings, the
    // same way the single-store list is capped below. Everything else is still reachable
    // through search and the shelves, which read the full catalogue.
    const pool = d.products
      .filter((p) => HOME.includes(p.c) && (p.o || []).length >= 2 && lowOf(p) !== null && lowOf(p) <= 500)
      .sort((a, b) => saveOf(b) - saveOf(a))
      .slice(0, 1200);
    const singles = d.products.filter((p) => HOME.includes(p.c) && (p.o || []).length === 1 && p.i).slice(0, 900);
    const stats = { n: 0, r: 0, old: 0 };
    for (const p of d.products) for (const x of p.o || []) { if (x.f === "n") stats.n++; else if (x.f === "r") stats.r++; else stats.old++; }
    const shelves = {};
    for (const p of d.products) if (p.c) shelves[p.c] = (shelves[p.c] || 0) + 1;
    const out = { schema: d.schema, built: d.built, verified: d.verified, syncedAt: d.syncedAt,
      count: d.count, freshness: d.freshness, shelves, shelfList: d.shelfList, stats, partial: true,
      products: pool.concat(singles) };
    const file = path.join(process.argv[2], "home.json");
    fs.writeFileSync(file, JSON.stringify(out));
    console.log("home.json: " + out.products.length + " products, " + Math.round(fs.statSync(file).size / 1024) + " KB, catalogue " + d.count);
  ' "$DIST/prices.json" "$DIST"
fi

for f in $DATA_FILES; do [ -f "$KEEP/$f" ] && cp "$KEEP/$f" "$f"; done
for f in $DATA_FILES; do [ -n "$DIST" ] && [ -f "$DIST/$f" ] && cp "$DIST/$f" "$f"; done

# The search index ships from the site itself, not from the release. A browser cannot
# read a release asset: release-assets.githubusercontent.com answers 200 with no
# Access-Control-Allow-Origin and refuses the preflight with 405, so fetch() from the
# page is blocked. index/ holds all.json (the combined index) and dXX.json (the product
# details for the same shards); the app finds it through data.json's assetBase.
if [ -d "$KEEP/index" ] && { [ -z "$DIST" ] || [ ! -f "$DIST/idx/all.json" ]; }; then
  # An app-only publish keeps the index that is already live.
  cp -r "$KEEP/index" index
  echo "index: carried forward from the live branch ($(ls index | wc -l) files)"
fi
if [ -n "$DIST" ] && [ -f "$DIST/idx/all.json" ] && [ -d "$DIST/dat" ]; then
  mkdir -p index
  cp "$DIST/idx/all.json" index/
  # The letter index shards and their manifest: one of these is all a search needs to
  # draw its first results on a slow phone, so they ship before the app starts using them.
  cp "$DIST"/idx/i*.json index/ 2>/dev/null || true
  [ -f "$DIST/idx/manifest.json" ] && cp "$DIST/idx/manifest.json" index/
  cp "$DIST"/dat/*.json index/
  echo "index: $(ls index | wc -l) files, $(du -sh index | cut -f1)"
fi

git checkout -q --orphan site-new 2>/dev/null || true
git add -A
git commit -q -m "site $TAG" || { echo "::error::nothing to publish"; exit 1; }

# A publish that changes nothing still exits 0, which is how a broken data publish stayed
# invisible for hours on 2026-12-07. After pushing, read the branch back and compare the
# blob of every data file this run committed against the blob the branch actually holds.
# Byte identity is cheap to check: git compares content hashes, not the 24 MB file.
verify_published() {
  git fetch --depth 1 origin "$SITE_BRANCH" --quiet || {
    echo "::error::pushed but cannot read $SITE_BRANCH back"; return 1; }
  local f want got
  for f in $DATA_FILES; do
    [ -f "$f" ] || continue
    want="$(git hash-object "$f")"
    got="$(git rev-parse "FETCH_HEAD:$f" 2>/dev/null || echo missing)"
    if [ "$want" != "$got" ]; then
      echo "::error::$SITE_BRANCH:$f is not the file this run committed (committed $want, branch holds $got)"
      return 1
    fi
  done
  if [ -f index/all.json ]; then
    want="$(git hash-object index/all.json)"
    got="$(git rev-parse "FETCH_HEAD:index/all.json" 2>/dev/null || echo missing)"
    if [ "$want" != "$got" ]; then
      echo "::error::$SITE_BRANCH:index/all.json is not the file this run committed (committed $want, branch holds $got)"
      return 1
    fi
    echo "verified: the search index is on the branch too"
  fi
  echo "verified: $SITE_BRANCH holds this run's data files byte for byte"
  return 0
}

for i in 1 2 3 4 5; do
  if git push -q -f origin "HEAD:$SITE_BRANCH"; then
    echo "published site $TAG on attempt $i"
    verify_published || { echo "::error::the branch does not hold what this run committed"; exit 1; }
    exit 0
  fi
  echo "push attempt $i failed, retrying"
  sleep 5
done
echo "::error::site not published after 5 attempts"
exit 1
