#!/usr/bin/env bash
# Backs up invented data, erases the database, restores it and compares (spec 011). Needs Docker and the local Supabase
# stack. IT ERASES THE LOCAL DATABASE. It never talks to anything but this computer. Runs in CI as `Backup and restore`.
set -euo pipefail
cd "$(dirname "$0")/../../.."

image=approval-desk-backup:test
dir=$(mktemp -d)
# When it fails, what the scripts said helps. All of it is invented.
trap 'status=$?; if [ "$status" -ne 0 ] && [ -f "$dir/log" ]; then cat "$dir/log"; fi; rm -rf "$dir"; exit "$status"' EXIT
mkdir "$dir/target"
org=b1100000-0000-0000-0000-000000000001
files=(c1100000-0000-0000-0000-00000000000{1,2,3})
contents=("%PDF invented invoice one" "%PDF invented invoice two" "%PDF invented invoice three")

pass() { echo "ok: $*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
same() { [ "$2" = "$3" ] || fail "$1: expected '$2', got '$3'"; pass "$1"; }

status=$(npx supabase status -o json)
local_setting() { node -e 'process.stdout.write(String(JSON.parse(process.argv[1])[process.argv[2]] ?? ""))' "$status" "$1"; }
s3_id=$(local_setting S3_PROTOCOL_ACCESS_KEY_ID)
s3_secret=$(local_setting S3_PROTOCOL_ACCESS_KEY_SECRET)
if [ -z "$s3_id" ] || [ -z "$s3_secret" ]; then fail "the local stack did not name its S3 keys"; fi

docker build --quiet -t "$image" jobs/backup >/dev/null
# In the image, as closed as in deploy/compose.yaml, but with this computer's network. Arguments before `--` go to docker.
in_image() {
  local options=()
  while [ "$1" != -- ]; do options+=("$1"); shift; done
  shift
  docker run --rm --interactive --network host --read-only --tmpfs /tmp:size=256m --cap-drop ALL --user "$(id -u):$(id -g)" \
    -v "$dir:/test" -e PGHOST=127.0.0.1 -e PGPORT=54322 -e PGUSER=postgres -e PGPASSWORD=postgres -e PGDATABASE=postgres -e PGSSLMODE=disable \
    -e SUPABASE_S3_URL=http://127.0.0.1:54321/storage/v1/s3 -e SUPABASE_S3_REGION=local \
    -e SUPABASE_S3_KEY_ID="$s3_id" -e SUPABASE_S3_SECRET="$s3_secret" \
    -e BACKUP_TARGET=/test/target -e BACKUP_SHOW_ERRORS=1 "${options[@]}" "$image" "$@"
}
sql() { in_image -- psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
storage() {
  in_image -e RCLONE_CONFIG=/dev/null -e RCLONE_S3_NO_CHECK_BUCKET=true -e RCLONE_CONFIG_S_TYPE=s3 -e RCLONE_CONFIG_S_PROVIDER=Other \
    -e RCLONE_CONFIG_S_ENDPOINT=http://127.0.0.1:54321/storage/v1/s3 -e RCLONE_CONFIG_S_REGION=local -e RCLONE_CONFIG_S_FORCE_PATH_STYLE=true \
    -e RCLONE_CONFIG_S_ACCESS_KEY_ID="$s3_id" -e RCLONE_CONFIG_S_SECRET_ACCESS_KEY="$s3_secret" -- rclone "$@"
}
# Every row of every table that is backed up, as one line per table: name, number of rows, hash of their contents.
fingerprint() {
  local tables table
  tables=$(sql -c "select format('%I.%I', schemaname, tablename) from pg_tables where schemaname = 'public' order by 1")
  for table in $tables auth.users auth.identities; do
    # An unused sign-in code comes back empty, on purpose.
    sql -c "select '$table', count(*), md5(coalesce(string_agg(r, chr(10) order by r), '')) from (select replace(t::text, 'invented-code', '\"\"') as r from $table t) rows"
  done
  sql -c "select 'audit_log_id_seq', last_value, is_called from public.audit_log_id_seq"
}
file_hashes() {
  local file
  for file in "$@"; do storage cat "s:invoices/$org/$file" >"$dir/file"; sha256sum <"$dir/file"; done
}
# Each run's words are kept, to check at the end that they say nothing about anybody.
backup() { in_image -e BACKUP_PUBLIC_KEY="$public_key" "$@" -- backup 2>&1 | tee -a "$dir/log"; }
restore() { in_image -e BACKUP_KEY_FILE=/test/key.txt -- restore "$@" 2>&1 | tee -a "$dir/log"; }

# --- Data
in_image -- age-keygen -o /test/key.txt 2>/dev/null
in_image -- age-keygen -o /test/other-key.txt 2>/dev/null
public_key=$(in_image -- age-keygen -y /test/key.txt)
npx supabase db reset --no-seed
empty=$(backup)
[[ "$empty" == *'0 files (0 new)'* ]] || fail "a backup before any upload: $empty"
pass "a backup before any upload works"
sql -v one="${contents[0]}" -v two="${contents[1]}" -v three="${contents[2]}" <jobs/backup/test/data.sql >/dev/null
for n in 0 1 2; do
  printf '%s' "${contents[$n]}" >"$dir/plain-$n"
  storage copyto "/test/plain-$n" "s:invoices/$org/${files[$n]}" --header-upload 'Content-Type: application/pdf'
done

# --- Backup
if backup -e PGPASSWORD= >/dev/null; then fail "a missing password was accepted"; fi
first=$(backup)
[[ "$first" == *'1 finished invoices without a file'* ]] || fail "an invoice without a file was not counted: $first"
pass "a finished invoice without a file is counted"
same "three files are backed up" 3 "$(find "$dir/target/files" -name '*.age' | wc -l)"
before=$(fingerprint)
hashes=$(file_hashes "${files[@]}")
[[ "$before" == *$'auth.users|2|'* && "$before" == *$'public.invoices|4|'* && "$before" == *$'public.audit_log|1|'* ]] || fail "the test data is not complete: $before"
sleep 1 # a set is named after its second
second=$(backup)
[[ "$second" == *'3 files (0 new)'* ]] || fail "the second backup stored files again"
pass "the second backup stores no file twice"

# --- Unreadable without the key
if grep -rFq -e 'example.com' -e 'invented invoice' -e 'secret-supplier' -e 'backup-test' -e "$org" "$dir/target"; then fail "the target holds readable data"; fi
names=$(find "$dir/target")
if [[ "$names" == *"$org"* || "$names" == *"${files[0]}"* ]]; then fail "a file's name at the target says whose it is"; fi
for file in $(cd "$dir/target" && find . -name '*.age'); do
  if in_image -- age --decrypt --identity /test/other-key.txt --output /dev/null "/test/target/$file" 2>/dev/null; then fail "another key opens $file"; fi
done
pass "nothing at the target can be read without the key"

# --- Wipe and restore
if restore latest >/dev/null; then fail "a database in use was overwritten"; fi
pass "a database in use is refused"
npx supabase db reset --no-seed
same "the database is empty" "0|0|0" "$(sql -c "select (select count(*) from auth.users), (select count(*) from public.invoices), (select count(*) from storage.objects)")"
restored=$(restore latest)
[[ "$restored" == *'warning: 1 finished invoices had no file'* && "$restored" == *'restore: done'* ]] || fail "the restore did not end well: $restored"
pass "an invoice that had no file is a warning, and the rest is restored"
same "no sign-in code works after a restore" 0 "$(sql -c "select count(*) from auth.users where recovery_token <> ''")"
same "every row is back, accounts and identities included" "$before" "$(fingerprint)"
same "every file is back" "$hashes" "$(file_hashes "${files[@]}")"
same "with its type" 3 "$(sql -c "select count(*) from storage.objects where bucket_id = 'invoices' and metadata ->> 'mimetype' = 'application/pdf'")"

# --- Ageing: a deleted invoice leaves the backups when the last set that needs it goes
sql -c "delete from public.invoices where id = '${files[2]}'"
storage deletefile "s:invoices/$org/${files[2]}"
newest=$(find "$dir/target/sets" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort | tail -n 1)
find "$dir/target/sets" -mindepth 1 -maxdepth 1 ! -name "$newest" -exec rm -r {} +
mv "$dir/target/sets/$newest" "$dir/target/sets/20200101T000000Z"
find "$dir/target/files" -type f -exec touch -d '5 days ago' {} +
backup
same "the old set is gone" 0 "$(find "$dir/target/sets" -name '20200101*' | wc -l)"
# The restored files have a new version, so both were stored again; the three old copies are gone.
same "and so is the deleted invoice's file" 2 "$(find "$dir/target/files" -name '*.age' | wc -l)"

# --- A file that is not the one that was uploaded
sql -c "update public.invoices set content_sha256 = repeat('0', 64) where id = '${files[0]}'"
backup
npx supabase db reset --no-seed
if wrong=$(restore latest); then fail "a wrong file was not noticed"; fi
[[ "$wrong" == *'0 files could not be restored and 1 are not the file'* ]] || fail "the restore failed for another reason: $wrong"
same "a wrong file fails the restore, after everything was restored" 2 "$(sql -c "select count(*) from storage.objects where bucket_id = 'invoices'")"

# --- Logs
if grep -Eiq "example\.com|invented|supplier|$org|$s3_secret|AGE-SECRET|postgres:|c1100000" "$dir/log"; then fail "a log line says too much"; fi
pass "the logs name no person, invoice or key"
echo "Backup and restore work."
