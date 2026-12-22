# Operations

Running the service after [setup](SETUP.md): releases, rollback, backups, restore, monitoring, and what to do when something is wrong. Commands are run on the server unless stated otherwise.

```sh
/opt/mon22r/bin/status.sh        # release, containers, health, backups, disk, recent log
/opt/mon22r/bin/compose.sh ...   # docker compose for the current release, e.g. logs -f app
```

Use `compose.sh` instead of plain `docker compose`: it supplies the image of the current release.

## Releases

A push to `main` runs the pipeline. Nothing is released unless every check before it passed.

1. **Validate**, on Node 22 and 24: format and lint, typecheck, tests, a search for anything private in this public repository, builds. Once per run also the dependency audit, the linters for workflows and shell scripts, and every screen of the Mini App opened in Chrome, as the owner and as an invited person, light and dark, on a narrow and a usual phone. The screenshots are attached to the run for five days.
2. **Image**, on arm64: build the image with the commit as its version and run its self-check (native SQLite, migrations, a capture, a backup round trip, packaged Mini App). Then two made-up people use it through a stand-in Bot API: setup, entries, an invitation, a crash with a message delivered twice, and a restart, with the ledger compared after each. It has to report healthy as this commit and stop cleanly. The image is then packed with its SHA-256.
3. **Release to production**, one at a time, never cancelled midway:
   - superseded runs skip deployment when their commit is no longer the tip of `main`;
   - the server checks the file against its SHA-256, loads it, and checks that its label names this commit;
   - the old process stops gracefully, confirming handled updates with Telegram and checkpointing the database;
   - a verified backup is written (`mon22r-pre-deploy-…`), including those final writes. If it cannot be written, the previous service is resumed and the release fails;
   - the stack switches to the new image; requests arriving during the switch wait in the proxy for up to 10 seconds;
   - the release counts only when the application reports healthy **as this commit**, inside the container and through the public address.
4. **Release notes**: the commit gets a tag such as `v2026.12.22-0e9cc22` (day and commit) and a [GitHub release](https://github.com/4wl2d/mon22r/releases) that lists the merged pull requests. These tags cannot be moved or deleted.

If the new version is not healthy within two minutes, the previous release is started again, the run fails, and the owner gets a Telegram message saying which version is running.

On the first cutover from a legacy source-built stack, the running image is preserved as `legacy`, including its original Compose definition. Keep chat and Mini App writes idle during that first deployment: it waits 40 seconds for the old poller to confirm its handled batch before stopping it. Pending Telegram updates are never discarded. Later releases have durable update IDs and graceful shutdown. The legacy source directory must remain available until `legacy` is no longer the previous release.

The version in use is always visible: `status.sh`, `https://<domain>/healthz`, and the bottom of the Mini App's settings. Both the internal and proxy checks require that exact version and a working poll loop; a 200 response containing the old Mini App page does not pass.

**When nothing is released.** A push that changed only what stays out of the image and off the server (docs, tests, `.github`, `deploy/ci`, lint settings) runs every check and stops there; the run's summary says so. The comparison is with the last release tag, so a release that failed is made up for by the next push, whatever that one contains. The rule is `deploy/ci/release-needed.sh`: anything it does not know is released. After a rollback, such a push does not bring the withdrawn version back; the next change of the application does.

To release the current `main` regardless, run **CI** manually with branch `main`. The same checks run first. A manual run on another branch never gets production credentials or deploys.

## Rollback

**Through GitHub:** Actions → *Roll back production* → Run workflow, type `rollback`.

**On the server:**

```sh
/opt/mon22r/bin/rollback.sh
```

Both start the previous release again and wait for it to report healthy. If the target cannot start, the saved current release is resumed and the operation fails. The current and the previous image stay on the server, including the first preserved `legacy` image, so a rollback needs no build. Running a successful rollback twice returns to where you were.

### Rollback and the database

A rollback switches the program, not the data. Whether that is safe is decided by the migration rule every change follows:

- A migration may only **add** (tables, columns with defaults, indexes). The previous release then keeps working on the newer schema, and rollback needs nothing else. Tests keep this true for the releases so far: a database migrated to the newest schema is written to the way the previous release writes.
- A migration that the previous release cannot live with must be marked `breaksOlderReleases`. The database then records a compatibility floor, and an older build **refuses to start** on it with a message that names the cause, instead of writing to a schema it does not understand.

When a release with such a migration fails its health check, the automatic rollback notices that the previous release does not start, restores the backup taken before the release, and starts the previous release on it. The replaced database files are kept (see below). Doing the same by hand:

```sh
/opt/mon22r/bin/restore.sh --previous mon22r-pre-deploy-<time>.sqlite.gz     # or: restore.sh --previous latest
```

This stops the application, puts the backup in place, and starts the previous release on it. `rollback.sh` cannot do it: it leaves the database alone, so the previous release refuses to start and the current one is resumed. `restore.sh` without `--previous` starts the current release, which migrates the restored database again. With `--previous`, `latest` means the newest backup made before a release.

Entries made between the release and the restore are not in the restored database. They are still in the files moved aside by the restore, and in your chat history.

## Backups

| Kind | When | Kept |
| --- | --- | --- |
| `mon22r-daily-…` | Once a day by the application, first one within a minute of start | newest 14 (`BACKUP_KEEP`) |
| `mon22r-pre-deploy-…` | Before every release | newest 5 |
| `mon22r-manual-…` | `/opt/mon22r/bin/backup.sh` | newest 10 |
| Copy in your Telegram chat | Weekly, only if anything in a ledger changed since the last copy | as long as the chat keeps it |

Every backup is made with SQLite's online backup, so it is consistent while the application is writing, and is checked with `PRAGMA integrity_check` before it gets its name. A file named `mon22r-…sqlite.gz` is a complete single-file database, gzip-compressed.

Backups on the server protect against a bad release or a mistake. Full-ledger uploads to Telegram are disabled by default. To keep an off-server copy, explicitly enable `BACKUP_TO_TELEGRAM=on` for the weekly copy to your chat, or copy `/opt/mon22r/backups` to a private destination of your choice. The directory belongs to the user the application runs as, so reading it may take `sudo`.

A failed backup is logged, reported to the owner in Telegram, and retried after 30 minutes. `/healthz` shows `lastBackupAt`.

## Restore

To restore on the same server:

```sh
ls /opt/mon22r/backups
/opt/mon22r/bin/restore.sh mon22r-daily-<time>.sqlite.gz     # or: restore.sh latest
```

The current release stays; to go back to the previous one as well, see [Rollback and the database](#rollback-and-the-database). The script verifies the backup first and changes nothing if it is damaged. Then it stops the application, moves the current database files aside inside the data volume as `mon22r.sqlite.before-restore-<time>`, puts the backup in place, starts the application, and waits for it to report healthy. Migrations newer than the backup are applied on start. If a restore is interrupted while the main file is absent, startup refuses to create an empty ledger and names the recovery file to restore.

To restore on a **new** server: complete [setup](SETUP.md) up to a first release, then

```sh
scp mon22r-<kind>-<time>.sqlite.gz <user>@<server>:/opt/mon22r/backups/
ssh <user>@<server> /opt/mon22r/bin/restore.sh mon22r-<kind>-<time>.sqlite.gz
```

A file from the Telegram chat is the same kind of file: download it and proceed as above.

To look inside a backup without restoring it:

```sh
gunzip -c mon22r-daily-<time>.sqlite.gz > check.sqlite && sqlite3 check.sqlite 'PRAGMA integrity_check; SELECT count(*) FROM transactions;'
```

Undoing a restore: stop the application (`compose.sh stop app`), move `mon22r.sqlite.before-restore-<time>` back to `mon22r.sqlite` inside the volume, start it again. Remove old `before-restore` files once you no longer need them; they are full copies.

## Monitoring and alerts

| Signal | Where it shows | What it means |
| --- | --- | --- |
| `/healthz` | `https://<domain>/healthz`, Docker health status | `ok` is false when the database cannot be read or polling has made no round for three minutes. |
| Telegram message "перезапущен после сбоя" | Owner's chat | The previous run ended without a clean stop: crash, kill, or power loss. Check the last entries with `/last`. |
| Telegram message "остановился: …" | Owner's chat | The process hit a fatal condition and exited; Docker restarts it. At most one such message per 30 minutes. |
| Telegram message about a release | Owner's chat | A release failed its checks; says which version is running. |
| Telegram message "Резервная копия не удалась" | Owner's chat | See the log; usually disk space or permissions on `/opt/mon22r/backups`. |
| Failed *Monitor* run | GitHub notification e-mail | The public address did not report healthy three times in a row, or the certificate expires within 10 days. Covers the case where the whole server is down and cannot send anything itself, but not quickly: see below. |
| Failed *CI* run on `main` | GitHub notification e-mail | A release did not go out, was rolled back, or is live without its notes. |

*Monitor* asks for a run every half hour, and GitHub starts scheduled runs only when it has room for them: in practice one to six times a day. It tells about an outage the same day, not within minutes. For that, point an uptime service at `/healthz`.

GitHub disables scheduled workflows in a repository with no activity for 60 days. Merging a dependency update counts as activity; otherwise re-enable *Monitor* on the Actions page.

The service recovers by itself from a crash (Docker restart policy), a stalled poll loop (the watchdog exits the process so it restarts), a reboot (Docker starts on boot), and Telegram or network errors (calls are retried, polling reconnects).

## Logs

```sh
/opt/mon22r/bin/compose.sh logs --since 1h app
/opt/mon22r/bin/compose.sh logs --since 1h app | grep '"level":"error"'
```

One JSON object per line: `time`, `level`, `message`, and fields. Requests are logged with method, route, status, and duration. Message text, notes, amounts, and launch data are never logged, and the bot token is masked if it ever appears in an error. Docker keeps five files of 10 MB per container.

## Troubleshooting

| Symptom | Check | Fix |
| --- | --- | --- |
| Bot does not answer | `status.sh`: is `app` running and healthy? | If it restarts in a loop, read the log for the reason. `polling failed` with 409 means a second instance uses the token: stop it. With 401 the token is wrong or revoked: fix `BOT_TOKEN` in `.env`, then `compose.sh up -d`. |
| Bot answers "Сбой, запись не сохранена" | Error lines in the log at that time | Nothing was written. Send the line again; if it repeats, the log has the stack. |
| Bot answers "Это сообщение уже обработано" | — | Telegram delivered the message again after a restart. The entry exists once; nothing to do. |
| Mini App says "Сессия истекла" | — | Launch data is valid for 24 hours. Close the Mini App and open it from the chat. |
| Mini App does not open at all | `curl -I https://<domain>/` | No answer: is `caddy` running, are ports 80 and 443 open, does the name resolve to the server? Certificate errors: `compose.sh logs caddy`. |
| Month shows no single total | `/healthz` is fine, estimate missing | Rates are fetched once a day; the log has `rates not refreshed` if the rate service fails. Totals per currency are unaffected. |
| Release failed | The failed run's log; `status.sh` | The previous version is running. Fix forward with a new commit. |
| Merge released nothing | Summary of *Decide on a release* in the run | Expected when only docs, tests, or the pipeline changed. To release anyway, run **CI** manually on `main`. |
| *Publish the release notes* failed | The run's log | The new version is live; only the tag is missing. Re-run the failed job. |
| Process refuses to start: "Database needs schema version …" | — | An older image was started on a newer database. Release a newer version, or restore the pre-deploy backup. |
| Disk filling up | `status.sh`, `docker system df` | `docker image prune` removes unused images; old `before-restore` files and backups can be deleted. |

## Routine

- **Token rotation:** `/revoke` in BotFather, put the new token in `/opt/mon22r/.env`, `compose.sh up -d`. Launch data signed with the old token stops working at once.
- **Deploy key rotation:** generate a new pair, add the public key with `bootstrap.sh --deploy-key`, replace the `DEPLOY_SSH_KEY` secret, remove the old line from `~/.ssh/authorized_keys`.
- **Dependency updates** arrive as pull requests: small updates of packages and all updates of actions once a month in one pull request each, a new major version of a package in its own, the base image and Caddy in the week their digest changes, fixes for known vulnerabilities at once. They pass the same gates and release like any change. The next long-term-support line of Node.js is not proposed: change it by hand in the `Dockerfile`, `.nvmrc`, `@types/node`, and the versions in `ci.yml`.
- **Operating system updates** are the server owner's job. A reboot is safe: the stack starts again by itself.
- **Restore drill:** once in a while, run the "look inside a backup" command above on the newest file from the Telegram chat.

[Back to README](../README.md) · [Setup](SETUP.md) · [Architecture](ARCHITECTURE.md)
