# Backup and restore

Copies the database and the invoice files, encrypted, to a folder or to online storage, and puts them back (spec 011). Needs only Docker.

```
docker build -t approval-desk-backup jobs/backup
```

## 1. Make the key (once, on your own computer)
```
docker run --rm approval-desk-backup age-keygen
```
It prints two lines that matter:
- `# public key: age1pq1...` is for `BACKUP_PUBLIC_KEY`. It is about 2,000 characters on one line, and not secret.
- `AGE-SECRET-KEY-...` opens every backup. Save the whole output as `key.txt` in a password manager and on a USB stick. **Never put it on the server or in
  the repository. If you lose it, every backup is lost.**

## 2. Settings
Write them to a file outside the repository, for example `backup.env`: one `NAME=value` per line, without quotes.

| Name | Secret | Value |
|---|---|---|
| `PGHOST`, `PGPORT`, `PGUSER` | no | Supabase, **Connect**, **Session pooler**: the host, `5432`, `postgres.<project ref>`. The direct address works only over IPv6 |
| `PGPASSWORD` | yes | The database password |
| `SUPABASE_S3_URL`, `SUPABASE_S3_REGION` | no | Supabase, **Storage**, **S3**: the endpoint and the region. Switch the S3 connection on |
| `SUPABASE_S3_KEY_ID`, `SUPABASE_S3_SECRET` | yes | A new access key on the same page. It can read and change all files |
| `BACKUP_TARGET` | no | A folder in the container (`/backup`), or a name and a path such as `b2:my-bucket/approval-desk` |
| `BACKUP_PUBLIC_KEY` | no | From step 1. Not needed to restore |
| `BACKUP_KEEP_DAYS` | no | Default 30 |
| `BACKUP_PING_URL` | yes | Optional. Called after each success. A free check at healthchecks.io emails you when the calls stop |
| `PGSSLMODE` | no | Default `require` |

For Backblaze B2 also `RCLONE_CONFIG_B2_TYPE=b2`, `RCLONE_CONFIG_B2_ACCOUNT=<key id>` and `RCLONE_CONFIG_B2_KEY=<application key>` (secret).

## 3. Take a backup today, into a folder
With `BACKUP_TARGET=/backup` in `backup.env`. PowerShell:
```
mkdir C:\approval-desk-backups
docker run --rm --env-file C:\path\to\backup.env -v C:\approval-desk-backups:/backup approval-desk-backup
```
Linux, so that the files are yours: add `--user "$(id -u):$(id -g)"` after `--rm`.

It ends with `backup: done: set 20270102T020000Z, 12 files (12 new), 0 old sets removed, 0 finished invoices without a file`.
If the last number is not 0, those invoices cannot be opened in the app either, and no restore can bring their files back: ask for them again. It also removes sets in that folder older than
`BACKUP_KEEP_DAYS`.

## 4. Every night, on the server with Coolify
1. At Backblaze: make a **private** bucket in another place than the server, and an application key for that bucket only, with read and write.
2. The `backup` service is already in `deploy/compose.yaml`; it only waits. In Coolify, fill in its names from `deploy/.env.example`, then deploy. There
   the two values from Backblaze are called `BACKUP_B2_KEY_ID` and `BACKUP_B2_KEY`, and `BACKUP_TARGET` is `b2:<bucket>/approval-desk`.
3. Open **Scheduled Tasks**, **Add**: name `nightly backup`, command `backup`, frequency `0 2 * * *` (the server's time), container `backup`, timeout `3600`.
   The default of 300 seconds is too short for the first run.
4. Press **Execute now** and read its output. Switch on a notification for failed scheduled tasks.
5. Set `BACKUP_PING_URL`: Coolify says nothing when the container is not running and the task is skipped.

Coolify's pages: [overview](https://coolify.io/docs/core/automation/scheduled-tasks/overview),
[create a task](https://coolify.io/docs/core/automation/scheduled-tasks/create-a-task).

**When the backup outgrows its room.** `/tmp` holds the compressed, encrypted dump and two copies of the largest invoice file. It is 256 MB of memory,
inside the service's limit of 512 MB. If a backup that used to work fails with "the database could not be dumped", or is killed, raise both in
`deploy/compose.yaml`, under `backup`: `tmpfs` (`/tmp:size=512m`) and `memory` (by the same amount: `768M`). The size of
`database.sql.gz.age` in the newest set says how close it is.

## 5. Restore
On your own computer, never on the server. On Linux, add `--user "$(id -u):$(id -g)"` after `--rm` in both commands, or the container cannot read your key.
1. Find out which backup, and its version of the schema:
   ```
   docker run --rm --env-file C:\path\to\backup.env -v C:\approval-desk-backups:/backup approval-desk-backup restore list
   ```
   `sets/<set>/migrations.txt` at the target can be read without the key. Its last line is the newest migration.
2. Make a new, empty Supabase project. Check out the commit whose newest file in `supabase/migrations/` is that migration, then
   `npx supabase link --project-ref <new project>` and `npx supabase db push --remote`.
3. Copy `backup.env` to `restore.env` and put in the **new** project's `PG*` and `SUPABASE_S3_*` values.
4. Restore (`latest`, or a set from the list):
   ```
   docker run --rm --env-file C:\path\to\restore.env -v C:\approval-desk-backups:/backup -v C:\path\to\key.txt:/key.txt:ro approval-desk-backup restore latest
   ```
   It must end with `restore: done`: then every file is the one that was uploaded.
   - `warning: 2 finished invoices had no file when the backup was made`: nothing is wrong with the restore. Those files were lost before.
   - `failed: the rest is restored, but ...`: some files could not be opened or are not the ones that were uploaded. Try an older set in another new project,
     or go on without them.
   - Any other failure after the rows are in: start again with another new project.
5. Set up sign-in in the new project (`docs/dev-setup.md`, "Hosted Supabase project"), and give the web app, the bridge and the cleanup job its address and keys.
6. Start with an empty Temporal. The bridge starts the waiting approvals again by itself.
7. Delete again what was deleted after that backup. Everybody has to sign in again.
8. Delete `restore.env` and take `key.txt` off the computer.

## When it fails
Exit code 2: the settings it names are missing or wrong. Exit code 1: the message says at which step.

| Message | Usual cause |
|---|---|
| the database cannot be reached, or refuses the user | Not the session pooler, a wrong password, or a paused project |
| the database could not be dumped | Supabase runs a newer PostgreSQL than the image, or `/tmp` is full (section 4) |
| the list of invoice files, or an invoice file | S3 switched off, or a wrong S3 key or region |
| the target cannot be read | A wrong key or bucket name |
| the folder in BACKUP_TARGET is not there | The `-v` part is missing |
| other migrations than the backup | Step 2: another commit |

What the tools themselves say is hidden, because it can name a customer. `BACKUP_SHOW_ERRORS=1` shows it, only for a database on this computer.

## Test
`bash jobs/backup/test/run.sh` with the local Supabase running. **It erases the local database.** CI runs it as `Backup and restore`.
