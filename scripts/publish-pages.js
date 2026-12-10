// publish-pages.js — one-step publish of the phone bundle to GitHub Pages.
//
// Layout it assumes (GitHub Pages "Deploy from a branch: main / docs"):
//   repo root   = this project (source, ignored big data via .gitignore)
//   repo /docs  = the built site (index.html, prices.json, version.json, icons, sw.js)
//
// Usage:
//   node scripts/publish-pages.js            build + copy + commit + push
//   node scripts/publish-pages.js --dry-run  build + copy only, no git
//
// Requirements: git repo with a remote, and credentials that can push
// (a token with contents:write, or an SSH deploy key). It never creates
// accounts, repos or paid services.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DOCS = path.join(ROOT, 'docs');
const dryRun = process.argv.includes('--dry-run');

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: opts.quiet ? 'pipe' : 'inherit' });
}
function tryRun(cmd, args) {
  try { return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }).trim(); }
  catch { return null; }
}

// 1. build dist/
console.log('[1/4] building dist/ ...');
try {
  run('node', ['publish.js'], { quiet: true });
} catch (e) {
  console.log('      build failed. If canonical-db.json is missing here, this repo is the source-only copy;' +
    ' build on the PC that holds the data, then publish from there.');
  process.exit(1);
}

// 2. copy dist/ -> docs/ (replace, so deleted files do not linger)
console.log('[2/4] syncing dist/ -> docs/ ...');
fs.rmSync(DOCS, { recursive: true, force: true });
fs.mkdirSync(DOCS, { recursive: true });
for (const f of fs.readdirSync(DIST)) {
  fs.copyFileSync(path.join(DIST, f), path.join(DOCS, f));
}
// GitHub Pages runs Jekyll by default; .nojekyll serves the files as-is.
fs.writeFileSync(path.join(DOCS, '.nojekyll'), '');
const version = JSON.parse(fs.readFileSync(path.join(DOCS, 'version.json'), 'utf8'));
console.log('      docs/ ready: ' + fs.readdirSync(DOCS).join(', '));
console.log('      data built: ' + version.built + ', ' + version.count + ' products');

// 3. git sanity
const inRepo = tryRun('git', ['rev-parse', '--is-inside-work-tree']) === 'true';
const remote = inRepo ? tryRun('git', ['remote', 'get-url', 'origin']) : null;
if (!inRepo) {
  console.log('[3/4] no git repo here. To publish, run once in ' + ROOT + ':');
  console.log('      git init -b main && git remote add origin <repo-url>');
  console.log('      then re-run: node scripts/publish-pages.js');
  process.exit(dryRun ? 0 : 2);
}
if (!remote) {
  console.log('[3/4] no origin remote set. Add one: git remote add origin <repo-url>');
  process.exit(dryRun ? 0 : 2);
}
console.log('[3/4] repo ok, origin = ' + remote);

if (dryRun) {
  console.log('[4/4] dry run: docs/ built, nothing committed.');
  process.exit(0);
}

// 4. commit + push (data and code in the same commit, so version.json never
//    points at prices.json that is not there yet)
console.log('[4/4] committing and pushing ...');
run('git', ['add', '-A', 'docs', 'publish.js', 'public', 'scripts', '.gitignore']);
const staged = tryRun('git', ['diff', '--cached', '--name-only']);
if (!staged) {
  console.log('      nothing changed, nothing to push.');
  process.exit(0);
}
// Keep the repo small: prices.json is ~12 MB, so the publish commit is amended
// in place instead of stacking a new 12 MB blob every run. Source commits below
// it stay untouched; only the top commit is rewritten (hence --force-with-lease).
const lastSubject = tryRun('git', ['log', '-1', '--pretty=%s']) || '';
const msg = 'publish: prices ' + version.built;
if (lastSubject.startsWith('publish: prices ')) {
  run('git', ['-c', 'user.name=price-app', '-c', 'user.email=price-app@users.noreply.github.com',
    'commit', '--amend', '-m', msg]);
  run('git', ['push', '--force-with-lease', 'origin', 'HEAD']);
  console.log('      pushed (amended publish commit).');
} else {
  run('git', ['-c', 'user.name=price-app', '-c', 'user.email=price-app@users.noreply.github.com',
    'commit', '-m', msg]);
  run('git', ['push', 'origin', 'HEAD']);
  console.log('      pushed.');
}
console.log('      Pages URL: ' + pagesUrl(remote));

function pagesUrl(r) {
  const m = /github\.com[:/]+([^/]+)\/([^/.]+)(\.git)?$/.exec(r.replace(/\s+$/, ''));
  if (!m) return '(set in repo Settings > Pages)';
  const [, owner, repo] = m;
  return repo.toLowerCase() === owner.toLowerCase() + '.github.io'
    ? 'https://' + owner + '.github.io/'
    : 'https://' + owner + '.github.io/' + repo + '/';
}
