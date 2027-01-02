# 011 Tasks

- [x] T1: Backup, restore, and a test of both on invented data
  - Done when: the CI job `Backup and restore` is green.
- [ ] T2: Switch on (the owner)
  - Make the key, take a first backup into a folder, make the B2 bucket, add the service and the scheduled task in Coolify.
  - Done when: a backup has run by itself at night, and the monitor knows about it.
- [ ] T3: Practise a restore into a throwaway Supabase project (the owner)
  - Done when: signing in there shows the invoices and opens a file.

| # | Acceptance criterion | Named tests |
|---|---|---|
| 1 | Everything comes back | `jobs/backup/test/run.sh` "every row is back, accounts and identities included", "every file is back", "with its type", "no sign-in code works after a restore" |
| 2 | Unreadable without the key | `jobs/backup/test/run.sh` "nothing at the target can be read without the key" |
| 3 | No file twice | `jobs/backup/test/run.sh` "the second backup stores no file twice" |
| 4 | Deleted files age out | `jobs/backup/test/run.sh` "the old set is gone", "and so is the deleted invoice's file" |
| 5 | Refusals | `jobs/backup/test/run.sh` "a database in use is refused", "a missing password was accepted" |
| 6 | Quiet logs | `jobs/backup/test/run.sh` "the logs name no person, invoice or key" |
| 7 | Never on real data in CI | `src/test/guardrails.test.ts` "never runs on real data in GitHub Actions, whose logs and artifacts are public" |
| 8 | Nothing there, missing or wrong | `jobs/backup/test/run.sh` "a backup before any upload works", "a finished invoice without a file is counted", "an invoice that had no file is a warning, and the rest is restored", "a wrong file fails the restore, after everything was restored" |
