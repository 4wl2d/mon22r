## What changed

<!-- What a person using the bot, or running the server, will notice, and why it is needed. Link the issue, if any. -->

## How it was checked

- [ ] `pnpm verify` passes
- [ ] A regression test covers the change, or it is explained why none is needed
- [ ] The Mini App changed: `pnpm smoke` passes, and there is a screenshot
- [ ] What the bot says or records changed: `pnpm scenario` passes
- [ ] In a shared ledger it works for the owner and for an invited person
- [ ] Docs updated where setup, operation, or behavior changed

Everything in it is made up: no real credentials, people, Telegram IDs, statements, or server addresses.

## Release notes

<!--
The title of this pull request becomes a line in the release notes, under the section its label picks
(`enhancement`, `bug`). Merging releases to production, unless only docs, tests, or the pipeline changed. Say so if
this adds a migration; if the migration is not additive, say that rolling back means `restore.sh --previous`
with the pre-deploy backup.
-->
