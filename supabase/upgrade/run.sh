#!/usr/bin/env bash
# Applies this change's new migrations to a database that already has data, as they will meet it in production.
# Usage: run.sh <commit the change starts from>. Needs the local Supabase stack; it erases the local database.
set -euo pipefail
base="$1"
url="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"

git cat-file -e "$base^{commit}" 2>/dev/null || git fetch --quiet --depth=1 origin "$base"
old=$(git ls-tree --name-only "$base" supabase/migrations/ | sed 's#.*/##; s/_.*//' | sort | tail -n 1)
added=$(comm -13 <(git ls-tree --name-only "$base" supabase/migrations/ | sed 's#.*/##' | sort) <(ls supabase/migrations | sort))
if [ -z "$added" ]; then
  echo "No new migrations."
  exit 0
fi
# One dated before what is already there would run out of order in production.
first=$(echo "$added" | head -n 1 | sed 's/_.*//')
if [[ ! "$first" > "$old" ]]; then
  echo "A new migration is dated before the newest one on the base: $first is not after $old." >&2
  exit 1
fi

npx supabase db reset --version "$old" --no-seed
psql "$url" -v ON_ERROR_STOP=1 --quiet -f supabase/upgrade/data.sql
npx supabase migration up --local
psql "$url" -v ON_ERROR_STOP=1 --quiet -f supabase/upgrade/check.sql
echo "The new migrations apply to a database with data in it."
