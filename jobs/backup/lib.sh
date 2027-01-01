# shellcheck shell=bash
# What the backup and the restore share. Sourced, never run.
#
# Logs: only `say` writes. What the tools say goes to a file that is thrown away, because it can hold an address, a
# file's name or a row. BACKUP_SHOW_ERRORS=1 shows it, for a database on this computer only.
# Exit codes: 0 done, 1 failed, 2 missing or wrong settings.
set -euo pipefail
umask 077

# shellcheck disable=SC2034 # used by the scripts that source this file
readonly BUCKET=invoices
program=${0##*/}
work=$(mktemp -d)
step="it could not start"
failure=1
wrong=()
exec 3>&2 2>"$work/errors"

say() { printf '%s: %s\n' "$program" "$*"; }

finish() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    status=$failure
    say "failed: $step"
    if [ "${BACKUP_SHOW_ERRORS:-}" = 1 ] && [[ "${PGHOST:-}" =~ ^(127\.0\.0\.1|localhost)$ ]]; then cat "$work/errors" >&3; fi
  fi
  rm -rf "$work"
  exit "$status"
}
trap finish EXIT

# needs NAME PATTERN: remembers the name of a setting that does not fit. Its value is never shown.
needs() { [[ "${!1:-}" =~ $2 ]] || wrong+=("$1"); }

stop_if_wrong() {
  [ "${#wrong[@]}" -eq 0 ] && return
  step="missing or wrong settings: ${wrong[*]}"
  failure=2
  exit 2
}

needs_target() { needs BACKUP_TARGET '^(/|[a-z0-9_]+:)[^[:space:]]+$'; }

needs_supabase() {
  needs PGHOST '^[A-Za-z0-9.-]+$'
  needs PGUSER '^[^[:space:]]+$'
  needs PGPASSWORD '.'
  needs SUPABASE_S3_URL '^(https://|http://(127\.0\.0\.1|localhost|host\.docker\.internal)[:/])[^[:space:]]+$'
  needs SUPABASE_S3_REGION '^[a-z0-9-]+$'
  needs SUPABASE_S3_KEY_ID '^[^[:space:]]+$'
  needs SUPABASE_S3_SECRET '^[^[:space:]]+$'
}

# The tools read all settings themselves, so no password is ever an argument that a process list would show.
prepare_target() {
  export RCLONE_CONFIG=/dev/null
  export RCLONE_B2_HARD_DELETE=true # otherwise Backblaze only hides what is deleted
  export RCLONE_S3_NO_CHECK_BUCKET=true
  target=${BACKUP_TARGET%/}
  # A folder that is not mounted would vanish with the container.
  step="the folder in BACKUP_TARGET is not there"
  [[ "$target" != /* ]] || [ -d "$target" ]
}

prepare_supabase() {
  export PGDATABASE=${PGDATABASE:-postgres} PGSSLMODE=${PGSSLMODE:-require} PGCONNECT_TIMEOUT=20
  export RCLONE_CONFIG_SUPABASE_TYPE=s3 RCLONE_CONFIG_SUPABASE_PROVIDER=Other RCLONE_CONFIG_SUPABASE_FORCE_PATH_STYLE=true
  export RCLONE_CONFIG_SUPABASE_ENDPOINT=$SUPABASE_S3_URL RCLONE_CONFIG_SUPABASE_REGION=$SUPABASE_S3_REGION
  export RCLONE_CONFIG_SUPABASE_ACCESS_KEY_ID=$SUPABASE_S3_KEY_ID RCLONE_CONFIG_SUPABASE_SECRET_ACCESS_KEY=$SUPABASE_S3_SECRET
  step="the database cannot be reached, or refuses the user"
  query 'select 1' >/dev/null
}

# One statement; its rows, with tabs between the columns.
query() { psql --no-psqlrc --quiet --tuples-only --no-align --field-separator=$'\t' --set=ON_ERROR_STOP=1 --command="$1"; }

# Which versions of the schema this database has, one per line.
migrations() { query 'select version from supabase_migrations.schema_migrations order by version'; }

# The complete backups at the target, oldest first. `files.txt` is written last, so a set without one is not complete.
complete_sets() {
  rclone lsf "$target/sets" --recursive --files-only --include '/*/files.txt' |
    sed -nE 's#^([0-9]{8}T[0-9]{6}Z)/files\.txt$#\1#p' | sort
}
