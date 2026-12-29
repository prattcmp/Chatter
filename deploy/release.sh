#!/usr/bin/env bash
#
# Runs on the VM as the "chatter" user. deploy.sh calls `deploy`; the rest are
# for you (and cron):
#
#   /opt/chatter/current/deploy/release.sh rollback         previous release's code
#   /opt/chatter/current/deploy/release.sh restore <file>   replace the database
#   /opt/chatter/current/deploy/release.sh maintenance      daily backup and cleanup
set -Eeuo pipefail
umask 077

ROOT=/opt/chatter
KEEP_RELEASES=5
# Backups to keep, by kind. Each is a full dump (about 700 MB by December
# 2026), so they add up fast: 14 of each once took a quarter of the disk.
keep_backups() {
  case "$1" in
    daily) echo 7 ;;
    *) echo 3 ;; # deploy, before-restore
  esac
}
export PATH="$ROOT/node/bin:$PATH" NODE_ENV=production CI=true

say() { echo "[$(date +%H:%M:%S)] $*"; }
die() { say "ERROR: $*"; exit 1; }

# A value from the production .env, read the way Node does (never sourced).
setting() {
  node -e '
    const env = require("node:util").parseEnv(require("node:fs").readFileSync(process.argv[1], "utf8"))
    process.stdout.write(env[process.argv[2]] || process.argv[3])
  ' "$ROOT/.env" "$1" "$2"
}

start_app() { sudo -n /usr/bin/systemctl start chatter; }
stop_app() { sudo -n /usr/bin/systemctl stop chatter; }

switch_to() {
  ln -sfn "releases/$1" "$ROOT/.current-new"
  mv -fT "$ROOT/.current-new" "$ROOT/current"
}

# Waits up to 30 seconds for /health.
healthy() {
  node -e '
    let [host, port] = process.argv.slice(1)
    if (host === "0.0.0.0") host = "127.0.0.1"
    if (host === "::") host = "::1"
    if (host.includes(":")) host = `[${host}]`
    const check = async () => {
      for (const end = Date.now() + 30_000; Date.now() < end; ) {
        try {
          const response = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(3000) })
          if (response.ok) return 0
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      return 1
    }
    check().then((code) => process.exit(code))
  ' "$(setting HOST localhost)" "$(setting PORT 3333)"
}

# mysql or mysqldump, with the production .env's login (never on the command line).
my() {
  local tool=$1
  shift
  "$tool" --defaults-file=<(node -e '
    const env = require("node:util").parseEnv(require("node:fs").readFileSync(process.argv[1], "utf8"))
    const quote = (value) => `"${value.replace(/[\\"]/g, "\\$&")}"`
    console.log(`[client]\nprotocol=tcp\nhost=${quote(env.DB_HOST || "127.0.0.1")}`)
    console.log(`port=${env.DB_PORT || 3306}\nuser=${quote(env.DB_USER || "")}`)
    console.log(`password=${quote(env.DB_PASSWORD || "")}`)
  ' "$ROOT/.env") "$@"
}

# backup <release folder> <prefix>: sets $backup_file. Safe while the app is
# running (for SQLite, through its backup API; copying the file isn't).
backup() {
  local target
  target="$ROOT/backups/$2-$(date -u +%Y%m%d-%H%M%S).$extension"
  if [ "$engine" = mysql ]; then
    my mysqldump --single-transaction --no-tablespaces --set-gtid-purged=OFF "$db" >"$target.partial"
  else
    (cd "$1" && node --input-type=module -e '
      import Database from "better-sqlite3"
      const db = new Database(process.argv[1], { fileMustExist: true })
      await db.backup(process.argv[2])
      db.close()
    ' "$db" "$target.partial")
  fi
  mv "$target.partial" "$target"
  backup_file=$target
  # Each kind is kept separately, so a busy day of deploys can't push out the daily ones.
  find "$ROOT/backups" -name "$2-*.$extension" | sort -r | tail -n +$(($(keep_backups "$2") + 1)) | xargs -r rm -f --
}

# Only with the app stopped. No file: leaves it empty.
replace_database() {
  if [ "$engine" = mysql ]; then
    # Recreated, as a failed migration can leave tables the backup doesn't have.
    my mysql -e "DROP DATABASE IF EXISTS \`$db\`; CREATE DATABASE \`$db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin" || return
    if [ -n "$1" ]; then my mysql "$db" <"$1"; fi
  else
    # Leftover journals belong to the old file.
    rm -f -- "$db" "$db-wal" "$db-shm" "$db-journal"
    if [ -n "$1" ]; then cp -- "$1" "$db"; fi
  fi
}

# How many migrations have run; 0 if the database is new.
migration_count() {
  if [ "$engine" = mysql ]; then
    local found
    found=$(my mysql -N -e "SHOW TABLES LIKE 'adonis_schema'" "$db") || return
    if [ -z "$found" ]; then echo 0; else my mysql -N -e 'SELECT COUNT(*) FROM adonis_schema' "$db"; fi
  elif [ ! -f "$db" ]; then
    echo 0
  else
    (cd "$1" && node --input-type=module -e '
      import Database from "better-sqlite3"
      const db = new Database(process.argv[1], { readonly: true, fileMustExist: true })
      console.log(db.prepare("select count(*) as n from adonis_schema").get().n)
    ' "$db")
  fi
}

recover() {
  local status=$?
  trap - EXIT
  set +e
  [ "$status" -ne 0 ] || status=1
  say "FAILED. Going back to ${old:-nothing (this was the first release)}."
  stop_app
  if [ "$database_changed" = true ]; then
    say "Restoring the database from before this release"
    replace_database "$backup_file" || say "WARNING: that failed. The backup is ${backup_file:-none (it was empty)}."
  fi
  if [ -n "$old" ]; then
    switch_to "$old"
    start_app
    if healthy; then say "$old is running again."; else say "WARNING: $old is not healthy either. See: journalctl -u chatter"; fi
  else
    rm -f "$ROOT/current"
  fi
  if [ "$remove_on_failure" = true ]; then rm -rf -- "${ROOT:?}/releases/${new:?}"; fi
  exit "$status"
}

deploy() {
  new=$1
  remove_on_failure=true
  local dir="$ROOT/releases/$new"
  # Until the app is stopped, a failure only discards the new folder.
  trap 'rm -rf -- "$ROOT/releases/$new"; say "FAILED before touching the running app."' EXIT

  say "Installing dependencies"
  cd "$dir"
  ln -s "$ROOT/.env" .env
  ln -s "$ROOT/data" tmp
  pnpm --filter . install --prod --frozen-lockfile --store-dir "$ROOT/.pnpm-store"

  # Also checks the MySQL login while the old version is still running.
  local before
  before=$(migration_count "$dir")
  if [ "$engine" = sqlite ] && [ -n "$old" ] && [ ! -f "$db" ]; then
    die "$db doesn't exist. Check DB_CONNECTION and DB_DATABASE in $ROOT/.env."
  fi

  trap recover EXIT
  say "Stopping the app"
  stop_app
  if [ "$before" -gt 0 ]; then
    say "Backing up the database"
    backup "$dir" deploy
  fi

  say "Running migrations"
  database_changed=true
  node ace migration:run --force
  # No migration ran, so a later failure must not undo newer messages.
  if [ "$(migration_count "$dir")" = "$before" ]; then
    database_changed=false
  fi

  say "Starting $new"
  switch_to "$new"
  start_app
  healthy || die "the new version didn't pass its health check. See: journalctl -u chatter"
  trap - EXIT
  say "Live: $new"

  # Tidy up: old releases (never the live one) and interrupted uploads.
  cd "$ROOT"
  find releases -mindepth 1 -maxdepth 1 -type d -name '2*' -printf '%f\n' | sort -r |
    tail -n +$((KEEP_RELEASES + 1)) | while read -r name; do rm -rf -- "releases/$name"; done
  find releases -mindepth 1 -maxdepth 1 -name '.incoming-*' -mmin +1440 -exec rm -rf -- {} +
  find logs -name '*.log' -mtime +30 -delete
}

rollback() {
  [ -n "$old" ] || die "nothing is deployed yet"
  new=$(find "$ROOT/releases" -mindepth 1 -maxdepth 1 -type d -name '2*' -printf '%f\n' |
    sort -r | awk -v live="$old" '$0 < live { print; exit }')
  [ -n "$new" ] || die "there is no older release"
  say "Rolling back from $old to $new (code only; the database stays as it is)"
  trap recover EXIT
  stop_app
  switch_to "$new"
  start_app
  healthy || die "$new didn't pass its health check"
  trap - EXIT
  say "Live: $new"
}

restore() {
  local source
  source=$(realpath -e -- "$1") || die "no such backup: $1"
  [ -n "$old" ] || die "nothing is deployed yet"
  [[ "$source" == *."$extension" ]] || die "not a $engine backup: $source"
  new=$old
  local before
  before=$(migration_count "$ROOT/current")
  trap recover EXIT
  stop_app
  if [ "$before" -gt 0 ]; then
    backup "$ROOT/current" before-restore
    say "The database being replaced is saved as $backup_file"
  fi
  database_changed=true
  replace_database "$source"
  # The backup may predate the live code.
  (cd "$ROOT/current" && node ace migration:run --force)
  start_app
  healthy || die "the app didn't pass its health check with this backup"
  trap - EXIT
  say "Restored $source"
}

maintenance() {
  backup "$ROOT/current" daily
  say "Saved $backup_file"
  (cd "$ROOT/current" && node ace auth:prune-tokens)
  (cd "$ROOT/current" && node ace chat:prune)
}

run() {
  # One at a time: overlapping runs would fight over the database.
  exec 9>"$ROOT/.lock"
  if ! flock -n 9; then
    if [ "$1" = deploy ]; then rm -rf -- "$ROOT/releases/$2"; fi
    die "another deploy or maintenance run is in progress; try again shortly"
  fi
  engine=$(setting DB_CONNECTION sqlite)
  if [ "$engine" = mysql ]; then
    db=$(setting DB_DATABASE '') extension=sql
    [[ "$db" =~ ^[A-Za-z0-9_-]+$ ]] || die "DB_DATABASE in $ROOT/.env isn't a MySQL database name"
  else
    db="$ROOT/data/$(setting DB_DATABASE db.sqlite3)" extension=sqlite3
  fi
  old=$(basename "$(readlink "$ROOT/current" || true)")
  new='' backup_file='' database_changed=false remove_on_failure=false
  "$@"
}

main() {
  case "${1:-}" in
    deploy) [[ "${2:-}" =~ ^[0-9]{8}-[0-9]{6}$ ]] || die "usage: release.sh deploy <release id>" ;;
    restore) [ -n "${2:-}" ] || die "usage: release.sh restore <backup file>"; set -- restore "$(realpath -- "$2")" ;;
    rollback | maintenance) ;;
    _run) shift; run "$@"; return ;;
    *) die "usage: release.sh rollback | restore <backup file> | maintenance" ;;
  esac
  # Detached from the SSH session, so a dropped connection can't leave the
  # app stopped halfway. This shell only follows the log.
  local log pid
  log="$ROOT/logs/$1-$(date -u +%Y%m%d-%H%M%S)-$$.log"
  : >"$log"
  setsid nohup bash "$(realpath "$0")" _run "$@" </dev/null >"$log" 2>&1 &
  pid=$!
  tail -n +1 -f --pid="$pid" "$log" || true
  wait "$pid"
}

# Last line: the whole file is read before anything runs, so cleaning up old
# releases can't pull the script out from under itself.
main "$@"; exit
