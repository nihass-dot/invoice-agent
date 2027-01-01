# 011 Plan

## Approach
One image with PostgreSQL's own tools, `age` and `rclone`, and two short shell scripts. No service, no open port, no npm package. The trade-off:
shell is harder to test than TypeScript, so the whole path is tested for real in CI instead of with stand-ins.

| File | What it does |
|---|---|
| `jobs/backup/Dockerfile` | The tools, pinned by version and checksum, for x86 and ARM |
| `jobs/backup/lib.sh` | Settings, messages, and what both scripts share |
| `jobs/backup/backup.sh` | One backup, then removes what is too old |
| `jobs/backup/restore.sh` | `list`, `latest` or one set |
| `jobs/backup/test/` | The test CI runs, and its invented data |

## Why these choices
- **Rows only.** Supabase's guide to [backup and restore](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
  dumps roles, schema and data apart, warns that changes to the `auth` and `storage` schemas need extra steps, and moves stored files separately. Our
  migrations already hold roles, schema and policies and are tested on every change, so only the rows are needed. They are restored as in the
  guide, with `session_replication_role = replica`. `storage.objects` is not dumped: uploading the files writes it.
- **Files through the [S3 endpoint](https://supabase.com/docs/guides/storage/s3/authentication)**, as in Supabase's guide to
  [copying files with rclone](https://supabase.com/docs/guides/self-hosting/self-hosted-s3).
- **`age`** ([releases](https://github.com/FiloSottile/age/releases)) needs only the public half to encrypt. `rclone`'s own encryption and `restic` need the same secret for
  writing and reading, so the server could read every backup.
- **`rclone`** speaks to B2, R2, Oracle and a plain folder with the same commands.

## Data
No migration. Nothing is written to the source database.

## Testing
`jobs/backup/test/run.sh` in the CI job `Backup and restore`: criteria 1 to 6 and 8. `src/test/guardrails.test.ts`, "the backup (spec 011)": criterion 7,
what the scripts print, and the pinned tools.

## Risks and rollback
- A new PostgreSQL major version at Supabase makes `pg_dump` refuse: the backup fails loudly. Raise the image's version.
- Downloads from Supabase count towards its free 5 GB a month. Only new files are downloaded, and the whole database each night: with a dump of more than
  about 100 MB, run it less often or pay.
- To go back: remove the scheduled task. Nothing else knows about it.
