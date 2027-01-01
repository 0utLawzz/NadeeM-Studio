# Studio delete protection and recovery

Permanent deletion is disabled at the Studio API and database-operation levels. The post and profile details show **Delete protected** rather than a destructive button. The old DELETE endpoints return HTTP 409; they never delete files, posts, profiles, or approval/audit history. SQLite guards additionally reject deletion of the twelve protected data tables, including destination accounts and assets. Pause a publishing destination or return a reel for revision instead. Explicit token disconnect is intentionally still available to the administrator: it revokes the local credential, not the profile or history.

The upload process may remove only newly created temporary copies after a rejected upload or after storage succeeds. Existing source/project files, rendered outputs, and database records are not removed by that cleanup. API requests to /.env, /.git, /data and /backups are rejected. Uploaded media remains authenticated, resolves only inside the uploads directory, and rejects hidden or symbolic-link filenames. .env and database files are excluded from Git and never included in the public dist deployment.

## Recovery

Data backups include SQLite (consistent snapshot) and uploads; manifests use SHA-256 and are verified. To create a backup into a new location:

    npm run backup:studio -- backup --data "B:\MY STUFF\Social Production Studio\Dashboard\data" --out "B:\MY STUFF\Social Production Studio\Backups\NEW-UNIQUE-BACKUP"

Verify before restoration:

    npm run backup:studio -- verify --from "B:\MY STUFF\Social Production Studio\Backups\NEW-UNIQUE-BACKUP"

Restore to a new empty folder, not over the live database:

    npm run backup:studio -- restore --from "B:\MY STUFF\Social Production Studio\Backups\NEW-UNIQUE-BACKUP" --to "B:\MY STUFF\Social Production Studio\Backups\Recovery-Copy"

The pre-cutover backup from 2027-01-01 is preserved. The local source rollback ref bb-rollback-precutover points to the older c2bfd80 commit. Restore source into a separate worktree with the matching backup before considering a cutover; never use that old code on a newer live DB without a verified backup and migration plan.

The data backup intentionally excludes .env secrets. For a Windows-user-bound encrypted recovery snapshot use this explicit command, with a new output under the local Backups folder outside the repository:

    pwsh -NoProfile -File scripts/protect-environment.ps1 -Mode Backup -Source "B:\MY STUFF\Social Production Studio\Dashboard\.env" -Output "B:\MY STUFF\Social Production Studio\Backups\Protected Environment\NEW-UNIQUE-BACKUP.dpapi"

The tool verifies the encrypted bytes by round trip before writing and refuses overwrite. The encrypted recovery file must be kept private. Verify readability using -Mode Verify -Source "PATH.dpapi". To recover use -Mode Restore -Source "PATH.dpapi" -Output "NEW-PRIVATE-FILE.env"; the output must not exist. Compare privately, then replace the live .env only during a controlled repair. A new encrypted snapshot should be taken after connection/secret changes.

DPAPI CurrentUser binds the encryption to the originating Windows user profile; the backup is not automatically recoverable on another computer/account. Do not upload secrets to GitHub, cloud drives or chat. The Studio's safeguards do not make files undeletable to an OS administrator or prevent someone from manually deleting the project folder. There is no broad Windows permission change; maintain separate protected offline backup copies for physical disk loss.

Windows QA: 19 route checks passed (including actual HTTP deletion refusal, byte-equal media, profile/history preservation, direct SQL delete guards and 404 for secret paths); 32 Phase A and 11 backup checks passed; TypeScript/build passed. DPAPI backup, verification, byte-identical restore and refusal to overwrite tested using synthetic secrets.
