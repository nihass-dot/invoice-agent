#!/usr/bin/env bash
# Puts a backup into an empty Supabase project that has the same migrations (spec 011). Run it on your own computer: it
# needs the private key. `restore list` names the backups, `restore latest` or `restore <set>` restores one.
# shellcheck source=lib.sh
source "${BACKUP_LIB:-/usr/local/lib/backup-lib.sh}" || exit 1

decrypt() { age --decrypt --identity "$BACKUP_KEY_FILE" --output "$2" "$1"; }

fetch_set() {
  step="there is no such complete backup"
  complete_sets >"$work/sets.txt"
  if [ "$wanted" = latest ]; then wanted=$(tail -n 1 "$work/sets.txt"); fi
  grep -qxF "$wanted" "$work/sets.txt"
  say "restoring $wanted"
  step="the backup could not be fetched"
  rclone copy "$target/sets/$wanted" "$work/set"
  step="the backup cannot be opened: wrong key, or damaged"
  decrypt "$work/set/database.sql.gz.age" "$work/database.sql.gz"
  decrypt "$work/set/objects.tsv.age" "$work/objects.tsv"
  gunzip "$work/database.sql.gz"
}

check_destination() {
  step="the destination has other migrations than the backup: see migrations.txt in the set"
  migrations | cmp --silent - "$work/set/migrations.txt"
  step="the destination is not empty: restore only into a new project"
  [ "$(query 'select (select count(*) from auth.users) + (select count(*) from public.organizations)')" = 0 ]
}

# Sign-in codes that were not used yet must not work in the new project. `left` keeps a missing one missing.
readonly empty_codes='update auth.users set
  confirmation_token = left(confirmation_token, 0), recovery_token = left(recovery_token, 0),
  email_change_token_new = left(email_change_token_new, 0), email_change_token_current = left(email_change_token_current, 0),
  phone_change_token = left(phone_change_token, 0), reauthentication_token = left(reauthentication_token, 0)'

restore_database() {
  step="the rows could not be restored; nothing was changed"
  # As Supabase's guide does it: no trigger runs, and it is all or nothing.
  psql --no-psqlrc --quiet --single-transaction --set=ON_ERROR_STOP=1 \
    --command='set session_replication_role = replica' --file="$work/database.sql" --command="$empty_codes" >/dev/null

  step="a table does not have as many rows as the backup"
  awk -F ' ' '
    rows { if ($0 == "\\.") { print table "\t" count; rows = 0 } else count++; next }
    /^COPY .* FROM stdin;$/ { table = $2; count = 0; rows = 1 }' "$work/database.sql" >"$work/counts.tsv"
  [ -s "$work/counts.tsv" ]
  local table count
  while IFS=$'\t' read -r -u 4 table count; do
    [ "$(query "select count(*) from $table")" = "$count" ]
  done 4<"$work/counts.tsv"
  say "$(wc -l <"$work/counts.tsv") tables restored"
}

# Fetches, opens and uploads one file. Leaves it in $work/plain.
restore_file() {
  local key=$1 name=$2 type=$3
  rm -rf "$work/plain" "$work/cipher"
  rclone copyto "$target/files/$key.age" "$work/cipher" &&
    decrypt "$work/cipher" "$work/plain" &&
    # The bucket accepts three types, and the name says nothing about the type.
    rclone copyto "$work/plain" "supabase:$BUCKET/$name" --header-upload "Content-Type: $type"
}

# One bad file does not keep the others away: everything that can be restored is, and then it fails.
restore_files() {
  step="the list of invoices could not be read"
  local -A hashes=()
  local name hash key type restored=0 failed=0 different=0
  query "select org_id || '/' || id, content_sha256 from public.invoices where status <> 'uploading'" >"$work/hashes.tsv"
  while IFS=$'\t' read -r -u 4 name hash; do hashes[$name]=$hash; done 4<"$work/hashes.tsv"

  while IFS=$'\t' read -r -u 4 key name type; do
    if restore_file "$key" "$name" "$type"; then
      restored=$((restored + 1))
      hash=$(sha256sum <"$work/plain")
      # A file without a finished invoice has no hash to compare with.
      if [ "${hashes[$name]:-${hash%% *}}" != "${hash%% *}" ]; then different=$((different + 1)); fi
    else
      failed=$((failed + 1))
    fi
    unset "hashes[$name]"
  done 4<"$work/objects.tsv"
  say "$restored files restored"
  if [ "${#hashes[@]}" -ne 0 ]; then say "warning: ${#hashes[@]} finished invoices had no file when the backup was made"; fi

  step="the rest is restored, but $failed files could not be restored and $different are not the file that was uploaded"
  [ $((failed + different)) -eq 0 ]
}

wanted=${1:-}
if [[ ! "$wanted" =~ ^(list|latest|[0-9]{8}T[0-9]{6}Z)$ ]]; then
  step="say what to restore: list, latest or a set from the list"
  failure=2
  exit 2
fi
needs_target
if [ "$wanted" != list ]; then
  needs_supabase
  BACKUP_KEY_FILE=${BACKUP_KEY_FILE:-/key.txt}
  [ -r "$BACKUP_KEY_FILE" ] || wrong+=(BACKUP_KEY_FILE)
fi
stop_if_wrong
prepare_target

if [ "$wanted" = list ]; then
  step="the target cannot be read"
  complete_sets
else
  prepare_supabase
  fetch_set
  check_destination
  restore_database
  restore_files
  say "done"
fi
