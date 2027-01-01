#!/usr/bin/env bash
# Upgrade the existing Training installation. Run from a fetched, pinned main
# commit with that same commit as $1. No first install, seeding or proxy changes.
set -Eeuo pipefail

root=/opt/itcp-training
web=/var/www/itcp-training
app=itcp-training-api
origin=https://itcpeurope.nl
api=http://127.0.0.1:4300/api/v1
rev=${1:-}
die() { echo "STOP: $*" >&2; exit 1; }
cd "$root"
[[ $(pwd -P) == "$root" && $(git rev-parse --show-toplevel) == "$root" ]] || die 'Unexpected checkout'
exec 9>.git/training-release.lock
flock -n 9 || die 'Another update is running'
[[ $rev =~ ^[0-9a-f]{40}$ ]] || die 'Expected a full commit ID'
git merge-base --is-ancestor "$rev" origin/main || die 'Release is not on origin/main'
old=$(git rev-parse HEAD)
git merge-base --is-ancestor "$old" "$rev" || die 'Cannot fast-forward this installation'
check_tree() {
  [[ $(git branch --show-current) == main && $(git rev-parse HEAD) == "$old" ]] || die 'Expected unchanged main checkout'
  git -c core.fileMode=false diff --quiet || die 'Local tracked changes'
  git diff --cached --quiet || die 'Staged changes'
}
check_tree
[[ -s .env && -s server/dist/server.js && -d node_modules && -s $web/index.html && ! -L $web ]] || die 'Expected existing Training installation'
check_pm2() {
  pm2 jlist | node -e '
    const list = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const matches = list.filter(p => p.name === process.argv[1]);
    const e = matches[0]?.pm2_env;
    if (matches.length !== 1 || e?.status !== "online" || e.pm_cwd !== process.cwd()
        || e.pm_exec_path !== process.cwd()+"/server/dist/server.js") process.exit(1);
  ' "$app"
}
request() {
  curl -q --noproxy '*' --silent --show-error --connect-timeout 3 --max-time 8 \
    --resolve itcpeurope.nl:443:127.0.0.1 "$@"
}
health() {
  request -f "$1/health" | node -e '
    const d = JSON.parse(require("fs").readFileSync(0, "utf8")).data;
    if (d?.database !== "connected" || d?.status !== "ok") process.exit(1);
  '
}
wait_api() {
  for _ in {1..20}; do
    if health "$api" 2>/dev/null; then return 0; fi
    sleep 2
  done
  echo 'Training health failed' >&2
  return 1
}
check_pm2 || die 'Check PM2 process name, path and status'
nginx -t
health "$api" || die 'Current Training API is unhealthy'
health "$origin/api/v1" || die 'Current Training HTTPS endpoint is unhealthy'
echo "Training $old -> $rev"
echo 'Preflight OK. Building outside the running application.'
mkdir -p -m 700 "$root-backups"
backup=$(mktemp -d "$root-backups/$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")
echo "Release files: $backup"
stage=$backup/build
mkdir -p "$stage" "$backup/old" "$backup/failed"
printf '%s\n' "$old" > "$backup/previous-commit"
git archive "$rev" | tar -x -C "$stage"
(
  cd "$stage"
  npm ci --include=dev --no-audit --no-fund
  for file in .env .env.local .env.production .env.production.local; do
    if [[ -f $root/$file ]]; then ln -s "$root/$file" "$file"; fi
  done
  npm run build
  [[ -s server/dist/server.js && -s server/dist/routes/timeRoutes.js && -s client/dist/index.html ]]
  grep -Fq 'Monthly draft' client/dist/assets/*.js
)
check_tree
check_pm2 || die 'Training process changed during build'
cp -a "$web" "$backup/old/web"
paths=(node_modules client/node_modules server/node_modules server/dist client/dist)
for path in "${paths[@]}"; do
  mkdir -p "$backup/old/$(dirname "$path")" "$backup/failed/$(dirname "$path")"
done
temp_index=
rollback() {
  local status=$? path broken=0
  trap - EXIT INT TERM HUP
  set +e
  echo "Deployment interrupted. Restoring Training from $backup" >&2
  for path in "${paths[@]}"; do
    if [[ -e $backup/old/$path || -L $backup/old/$path || -f $backup/old/$path.absent ]]; then
      if [[ -e $path || -L $path ]]; then mv -T "$path" "$backup/failed/$path" || broken=1; fi
      if [[ ! -f $backup/old/$path.absent ]]; then mv -T "$backup/old/$path" "$path" || broken=1; fi
    fi
  done
  [[ -z $temp_index ]] || rm -f -- "$temp_index"
  cp -a "$backup/old/web/." "$web/" || broken=1
  pm2 restart "$app" >/dev/null || broken=1
  wait_api && health "$origin/api/v1" && check_pm2 || broken=1
  if ((broken)); then echo 'ROLLBACK NEEDS ATTENTION' >&2; else echo "ROLLBACK OK: $old" >&2; fi
  exit "$status"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
for path in "${paths[@]}"; do
  if [[ -e $path || -L $path ]]; then mv -T "$path" "$backup/old/$path"; else touch "$backup/old/$path.absent"; fi
  if [[ -d $stage/$path ]]; then mv -T "$stage/$path" "$path"; fi
done
pm2 restart "$app" >/dev/null
wait_api
health "$origin/api/v1"
echo 'API OK: MongoDB connected, HTTPS OK'
for base in "$api" "$origin/api/v1"; do
  code=$(request -o /dev/null -w '%{http_code}' "$base/time")
  [[ $code == 401 ]] || die "Expected authenticated time route (401), got $code"
  request -f -H "Origin: $origin" "$base/time/assistant/browser" | node -e '
    if (JSON.parse(require("fs").readFileSync(0,"utf8")).data?.paired !== false) process.exit(1);
  '
done
echo 'TIME OK: login required, assistant unpaired'
# Keep old hashed assets for tabs opened before the release. Publish HTML last.
for file in client/dist/*; do
  [[ $file == client/dist/index.html ]] || cp -a "$file" "$web/"
done
temp_index=$(mktemp "$web/.index.XXXXXX")
install -m 644 client/dist/index.html "$temp_index"
mv -fT "$temp_index" "$web/index.html"
temp_index=
for url in / /admin/time /time-assistant; do
  request -f "$origin$url" | cmp -s - client/dist/index.html || die "Wrong HTML at $url"
done
for file in client/dist/assets/*.js client/dist/assets/*.css; do
  request -f "$origin/${file#client/dist/}" | cmp -s - "$file" || die "Asset check failed: $file"
done
check_pm2
health "$api"
echo 'WEB OK: Training pages, JavaScript and CSS match the release'
check_tree
git -c core.fileMode=false merge --ff-only --no-edit "$rev"
trap - EXIT INT TERM HUP
echo "TRAINING DEPLOY OK: $rev"
echo "Backup: $backup"
