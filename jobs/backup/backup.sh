#!/usr/bin/env bash
# One backup of the database and the invoice files (spec 011). Everything that could say something about a customer is
# encrypted here, for a key whose other half is not on this machine, before it is written to the target:
#
#   sets/<time>/database.sql.gz.age   the rows of `public` and the accounts
#   sets/<time>/objects.tsv.age       which encrypted file is which invoice
#   sets/<time>/migrations.txt        the schema's version
#   sets/<time>/files.txt             the encrypted files this set needs; written last
#   files/<hash>.age                  one invoice file, stored once and shared by the sets
#
# Settings: README.md. Then old sets, and files that no set needs any more, are removed.
# shellcheck source=lib.sh
source "${BACKUP_LIB:-/usr/local/lib/backup-lib.sh}" || exit 1

# Puts one stored file, encrypted, beside the others. Fails when it is not as long as the database says.
back_up_file() {
  local key=$1 name=$2 size=$3
  rm -rf "$work/plain" "$work/cipher"
  rclone copyto "supabase:$BUCKET/$name" "$work/plain" &&
    [ "$(stat -c %s "$work/plain")" = "$size" ] &&
    age --encrypt --recipient "$BACKUP_PUBLIC_KEY" --output "$work/cipher" "$work/plain" &&
    rclone copyto "$work/cipher" "$target/files/$key.age"
}

is_stored() { [ "$(query "select count(*) from storage.objects where bucket_id = '$BUCKET' and name = '$1'")" != 0 ]; }

encrypt_to() { age --encrypt --recipient "$BACKUP_PUBLIC_KEY" --output "$1"; }

back_up_database() {
  step="the database could not be dumped"
  # Named one by one: sessions stay behind, and everybody signs in again. Unused sign-in codes are columns of
  # auth.users, so they are in the encrypted dump; the restore empties them.
  pg_dump --data-only --no-owner --no-privileges --quote-all-identifiers \
    --table='public.*' --table=auth.users --table=auth.identities |
    gzip | encrypt_to "$work/set/database.sql.gz.age"
  migrations >"$work/set/migrations.txt"
  [ -s "$work/set/migrations.txt" ]
}

# After the dump, so that every invoice in it has had its file looked for.
back_up_files() {
  step="the list of invoice files could not be read"
  # The version is part of the key: a file that was replaced is a different file. Other names are debris (spec 007).
  query "select encode(sha256(convert_to(name || ':' || coalesce(version, ''), 'UTF8')), 'hex'), name, metadata ->> 'size',
                coalesce(metadata ->> 'mimetype', 'application/octet-stream')
           from storage.objects
          where bucket_id = '$BUCKET' and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$' order by name" >"$work/stored.tsv"

  step="the target cannot be read"
  # 3 is rclone's "no such folder": the first backup.
  rclone lsf --files-only "$target/files" >"$work/present.txt" || [ $? -eq 3 ]

  step="an invoice file could not be backed up"
  : >"$work/objects.tsv"
  local key name size type
  while IFS=$'\t' read -r -u 4 key name size type; do
    if ! grep -qxF "$key.age" "$work/present.txt"; then
      if back_up_file "$key" "$name" "$size"; then
        added=$((added + 1))
      elif is_stored "$name"; then
        exit 1
      else
        continue # deleted since the list was made
      fi
    fi
    printf '%s\t%s\t%s\n' "$key" "$name" "$type" >>"$work/objects.tsv"
  done 4<"$work/stored.tsv"
  encrypt_to "$work/set/objects.tsv.age" <"$work/objects.tsv"
}

# Nothing else would notice them, and a restore cannot bring back what was never there.
count_without_file() {
  step="the finished invoices without a file could not be counted"
  without_file=$(query "select count(*) from public.invoices i where i.status <> 'uploading' and not exists (
    select 1 from storage.objects o where o.bucket_id = '$BUCKET' and o.name = i.org_id || '/' || i.id)")
}

store_set() {
  step="the backup could not be written to the target"
  rclone copy "$work/set" "$target/sets/$now"
  cut -f 1 "$work/objects.tsv" >"$work/files.txt"
  rclone copyto "$work/files.txt" "$target/sets/$now/files.txt"
}

# Only after a good backup, so the newest one is never removed.
remove_old() {
  step="the backup is stored, but old ones could not be removed"
  local oldest set
  oldest=$(date -u -d "$keep_days days ago" +%Y%m%dT%H%M%SZ)
  rclone lsf --dirs-only "$target/sets" | sed -nE 's#^([0-9]{8}T[0-9]{6}Z)/$#\1#p' >"$work/all-sets.txt"
  while read -r -u 4 set; do
    if [[ "$set" < "$oldest" ]]; then
      rclone purge "$target/sets/$set"
      removed=$((removed + 1))
    fi
  done 4<"$work/all-sets.txt"

  # A file goes when no set needs it. If one list cannot be read, nothing goes.
  rclone copy "$target/sets" "$work/lists" --include '/*/files.txt'
  [ -f "$work/lists/$now/files.txt" ]
  cat "$work"/lists/*/files.txt | sort -u >"$work/needed.txt"
  # Two days' grace: another backup may be running that has not written its list yet.
  # 3 again: no invoice has been uploaded yet.
  rclone lsf --files-only --min-age 2d "$target/files" >"$work/settled.txt" || [ $? -eq 3 ]
  awk 'FILENAME == ARGV[1] { needed[$0 ".age"]; next } !($0 in needed)' "$work/needed.txt" "$work/settled.txt" >"$work/unneeded.txt"
  if [ -s "$work/unneeded.txt" ]; then rclone delete "$target/files" --files-from-raw "$work/unneeded.txt"; fi
}

needs_target
needs_supabase
needs BACKUP_PUBLIC_KEY '^age1[a-z0-9]+$'
keep_days=${BACKUP_KEEP_DAYS:-30}
needs keep_days '^[1-9][0-9]{0,3}$'
[ -z "${BACKUP_PING_URL:-}" ] || needs BACKUP_PING_URL '^https?://[^[:space:],"]+$'
stop_if_wrong
prepare_target
prepare_supabase

now=$(date -u +%Y%m%dT%H%M%SZ)
added=0
removed=0
mkdir "$work/set"
back_up_database
back_up_files
count_without_file
store_set
remove_old
say "done: set $now, $(wc -l <"$work/files.txt") files ($added new), $removed old sets removed, $without_file finished invoices without a file"

# So that an outside monitor can notice a night without a backup. The address is a secret.
if [ -n "${BACKUP_PING_URL:-}" ]; then
  printf '%s,answer\n' "$BACKUP_PING_URL" >>"$work/ping.csv" # in a file, because a process list shows arguments
  rclone copyurl --urls "$work/ping.csv" "$work/ping" || say "the monitor could not be told"
fi
