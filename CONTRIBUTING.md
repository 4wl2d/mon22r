# Contributing

mon22r is a self-hosted Telegram budget bot with a Mini App. The person who runs the server decides who may keep a ledger on it; the owner of a ledger can share it by invitation. What settles a trade-off: recording money must be as simple as possible. People write the way that comes naturally, and the bot understands.

Open a focused issue before proposing a large change. Public source availability does not grant a license; no open-source license has been selected.

## Local checks

Node.js 22 or 24 and pnpm 10.34.9, as pinned in `package.json`:

```sh
pnpm install --frozen-lockfile
pnpm verify      # format and lint, typecheck, tests, the pipeline's own checks, builds
pnpm format      # apply formatting and safe lint fixes
```

Three more, for changes they concern:

```sh
pnpm preview     # the Mini App on a throwaway ledger, to work on the interface
pnpm smoke       # every screen in Chrome: errors, failed requests, sideways overflow, light and dark
pnpm scenario    # the built application used by two people through a stand-in Bot API, with a crash and a restart
```

`pnpm smoke` uses the installed Chrome; `CHROME_PATH` points it at another Chromium. The scenario is a list of steps with expected answers in `deploy/ci/scenario.mjs`. Change it together with what the bot says or does.

Tests use made-up data, temporary databases, and a local stand-in for the Bot API. They never reach Telegram or a real ledger. Never run a local copy with the token of a bot that is in use.

## Pull requests

- Branch from `main`, keep the diff focused, and say how you checked the change.
- Keep currencies apart, money exact, transfers out of totals, ledgers isolated from each other, and months on the ledger's time zone. In a shared ledger, check what the owner may do and what an invited person may.
- Add a regression test for changed behavior. Use made-up people, accounts, dates, and amounts in fixtures and screenshots.
- **Migrations are additive.** Add tables, columns with defaults, or indexes, so the previous release still runs on the new schema and a rollback needs no data change. If that is impossible, set `breaksOlderReleases` on the migration and say so in the pull request: rolling such a release back means restoring the pre-deploy backup with `restore.sh --previous`.
- Keep `.env`, database files, statements, launch data, tokens, Telegram IDs, and server addresses out of the repository and out of logs. `pnpm verify` looks for the obvious ones. Made-up bot tokens start with `1000000:`, made-up servers use `example.com`, `.test`, or an address from RFC 5737.
- Update the docs when setup, operation, or behavior changes.
- Text people read in the chat and the Mini App is Russian. Code, comments, docs, and commit messages are English.
- Label the pull request `enhancement` or `bug` when it is one. Labels for the parts it touches are added by themselves, and the release notes are grouped by them.
- Merging to `main` releases to production once the checks pass, unless only docs, tests, or the pipeline changed. A single maintainer may merge their own pull request.

See [setup](docs/SETUP.md), [operations](docs/OPERATIONS.md), [architecture](docs/ARCHITECTURE.md), and the [security policy](.github/SECURITY.md). Report suspected vulnerabilities privately, not in a public issue.
