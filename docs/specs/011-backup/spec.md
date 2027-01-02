# 011 Nightly backup and restore

- Status: implemented; runs once the owner has made a key and chosen a destination
- Owner: nihass-dot
- Related ADRs: 0001 (tenancy and RLS), 0004 (invoice file storage), 0013 (web app hosting)
- Depends on: spec 006 (deployment), spec 007 (cleanup)

## Goal
Supabase's free plan makes no backups, and its dumps never hold the stored files. A lost project would lose every
invoice. One small program copies the database and the invoice files every night, encrypted before they leave the machine,
and a second one puts them into a new project. CI proves both, every time, on invented data.

## User stories
- As the operator, I get a backup each night without doing anything, and I hear about it when one fails.
- As the operator, I can take a backup today into a folder on my own computer, without an account anywhere.
- As the operator, I can restore into a new Supabase project by following written steps.
- As a customer, nobody who finds the backups can read my invoices, and what I delete leaves the backups too.

## Rules and behavior
### What is in it
1. **Rows:** every table in `public`, and the accounts (`auth.users`, `auth.identities`). Sessions and refresh tokens stay out:
   after a restore everybody signs in again. Sign-in codes that were not used yet are columns of `auth.users`, so they are in the encrypted
   dump; the restore empties them.
2. **Files:** every object in the `invoices` bucket whose name is `<id>/<id>`. Other names are debris (spec 007).
3. **Not in it:** the schema, policies, grants and the bucket, because the repository's migrations make them; settings of the
   Supabase project (sign-in, redirect addresses, mail server) and all keys; Temporal (spec 006 rule 29); Redis.
   The version of the schema is written beside the dump.
4. The files are listed after the dump, so each finished invoice in the dump has its file, unless it was deleted in between.
   Finished invoices that have no stored file are counted, and the number is in the last line of each backup. It should be 0.

### Secrecy
5. **Encrypted first.** Rows, files and the list of names are encrypted with `age` for a public key before anything is written to the
   destination. The private key is never on the server. Without it the backups are worthless, to a thief and to us.
6. **Readable at the destination:** the time of a backup, how many files it has and their sizes, the schema's version, and hashes that stand
   for files. No name, address or organization id.
7. **Logs** hold times, counts and the step that failed. What the tools say is thrown away, because it can name a row or a file.
8. **Never in GitHub Actions on real data** (spec 006 rule 23). The repository is public. CI runs it on its own local stack only.

### Keeping and removing
9. A backup is a set: `sets/<time>/`. Its last file, `files.txt`, marks it complete; an unfinished set is never offered for a restore.
10. Each invoice file is stored once and shared by the sets. Thirty full copies would not fit a free destination, nor Supabase's free
    5 GB of downloads a month.
11. Sets older than `BACKUP_KEEP_DAYS` (default 30) are removed, only after a new one is complete. Then files go that no set
    needs. If one set's list cannot be read, no file is removed.
12. **Erasure.** What is deleted from the product is in no new backup. It leaves the old ones when the last set that holds it is removed:
    after `BACKUP_KEEP_DAYS` and about a day. This needs the nightly run to work; if it stops, nothing ages.
    After a restore, repeat the deletions made since that backup: keep a list of the deleted ids, without names.

### Running
13. Exit code 0: done. 1: failed. 2: a setting is missing or wrong (named, without its value).
14. **On the server** it is a Coolify scheduled task. Those run a command inside a container that is already running, so the service
    only sleeps. See `jobs/backup/README.md`.
15. Coolify reports a failed task, but not one it skipped. So `BACKUP_PING_URL`, an outside monitor, is called after each success.

### Restoring
16. Restoring needs the private key and an empty project with the same migrations. Anything else is refused before a row is written.
17. Rows go in as one transaction, without triggers. The number of rows per table is compared with the dump, the files with the
    hashes in the database. A file that cannot be opened, or is not the one that was uploaded, does not stop the others: everything else is
    restored, and then the restore fails with the numbers. An invoice that had no file when the backup was made is a warning, not a failure.
18. **Practise it** before the first customer, and then every three months, into a throwaway project.

## Edge cases
- Two backups at once: each makes its own set. Files younger than two days are never removed, so neither takes the other's.
- A file is deleted while the backup runs: it is left out. A file that cannot be read for another reason fails the backup.
- The destination is full or away: the backup fails, the old ones stay.
- A file was replaced under the same name: its version is part of the key, so it is stored again.
- Nothing has been uploaded yet: the backup holds the rows and no files.
- The private key is lost: every backup is lost. Keep it in two places.

## Known and accepted
- **The server holds strong secrets:** the database password and the storage's S3 keys. Supabase has no read-only S3 key, and these pass by the
  policies. A narrower database role is an open question.
- **A taken-over server could delete the backups**, or write false ones: `age` hides, it does not sign. Copy the folder to your own computer once a month.
- At most a day of work is lost. What was paid or approved after the backup must be looked up elsewhere.
- `PGSSLMODE=require` encrypts but does not check who answers. Set `verify-full` and `PGSSLROOTCERT` with the project's certificate to check.
- The dump and the files are not of the same instant (rule 4).
- The tools are pinned by version and checksum. Somebody has to raise them by hand.

## Acceptance criteria
1. Given invented data, when it is backed up, wiped and restored, then every table in `public`, the accounts and the identities have the same
   rows with the same contents, and each file has the same hash and type. No sign-in code from before works.
2. Given the destination, then nothing in it can be read without the private key, and no name there says whose it is.
3. Given a second backup, then no file is stored twice.
4. Given a deleted invoice, when the last set that needs its file is removed, then the file is gone too.
5. Given a database that is in use, or a missing setting, then nothing is written and the exit code says so.
6. Given the logs of all these runs, then they name no person, invoice or key.
7. Given any workflow, then it has no backup secret and runs these scripts only as the test.
8. Given no upload yet, then the backup works. Given a finished invoice without a file, then the backup counts it and the restore brings back the rest.
   Given a file that is not the one that was uploaded, then everything is restored and the exit code is 1.

## Out of scope
- Restoring one organization or one invoice; point-in-time recovery; backing up Temporal.
- A rule for how long invoices are kept in the product itself (an accountant has to say).

## Destinations
Read on 2027-01-02. Expected size: at most 900 MB of files, and 30 small dumps.

| Destination | Free | Card | Notes |
|---|---|---|---|
| **[Backblaze B2](https://www.backblaze.com/cloud-storage/pricing)** (recommended) | First 10 GB always; downloads free up to 3 times what is stored; then $6.95 per TB a month | [Not needed](https://www.backblaze.com/sign-up/cloud-storage-v2) | A key can be limited to one bucket. Deleted files are only hidden unless told otherwise, which the program does |
| [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/) | 10 GB a month, 1 million writes, 10 million reads, free downloads | [A subscription through a checkout](https://developers.cloudflare.com/r2/get-started/); Cloudflare's page does not say whether a card is needed | Works the same with other settings |
| [Oracle Object Storage](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) | 20 GB, 50,000 requests a month | Not stated on that page | If the server is at Oracle too, one lost account takes both |
| A folder on your computer | Your disk | No | Good for today. Nobody does it every night |

## Open questions
None blocks the use of it.
- A database role that can only read, in place of `postgres`.
- B2's Object Lock, so that even the server cannot delete a backup before its time. It would delay erasure.
