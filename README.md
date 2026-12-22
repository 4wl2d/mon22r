<p align="center">
  <img src="docs/assets/hero.svg" alt="mon22r. Self-hosted Telegram ledger." width="1280" />
</p>

<p align="center">
  <a href="https://github.com/4wl2d/mon22r/actions/workflows/ci.yml"><img src="https://github.com/4wl2d/mon22r/actions/workflows/ci.yml/badge.svg" alt="CI workflow status" /></a>
  <a href="https://github.com/4wl2d/mon22r/security/code-scanning"><img src="https://img.shields.io/badge/CodeQL-code%20scanning-a68445?style=flat&amp;labelColor=252820" alt="CodeQL code scanning" /></a>
  <img src="https://img.shields.io/badge/TypeScript-5.9-a68445?style=flat&amp;labelColor=252820" alt="TypeScript 5.9" />
  <img src="https://img.shields.io/badge/self--hosted-SQLite-a68445?style=flat&amp;labelColor=252820" alt="Self-hosted with SQLite" />
</p>

# mon22r

A ledger of spending and income in Telegram, for yourself or together with people you invite. Write to the bot the way you would tell a friend, look at the month in a Mini App, keep bills and expected income in view. You run the server and own its SQLite file.

**[Set up](docs/SETUP.md)** · **[Operate](docs/OPERATIONS.md)** · **[Architecture](docs/ARCHITECTURE.md)**

## In the chat

There is no format to learn. These are all the same entry:

```text
кофе 350
350 кофе
потратил 350 на кофе
взял кофе за триста пятьдесят
```

And these are the other things the bot understands:

```text
вчера взял кофе за 350 с карты            the day and the account, in any order
продукты 2300, хлеб 90, такси 1,2к        several entries in one message
обед 900 #кафе                            your own category; a tag creates it if needed
зарплата 180000 · пришёл аванс 40к        income
вернули за кроссовки 5000                 refund, lowers spending
с карты на наличные 5000                  between accounts
обменял 500 евро на 58600 динар           exchange: what you gave, then what you got
жду зарплату 180000 5-го                  expected income
каждый месяц аренда 65000 1-го            regular payment; the bot asks on the day
лимит на кафе 15000                       monthly limit for a category
на карте 45200                            what an account holds now
сколько ушло на кофе в октябре            a question
```

- **It asks instead of failing.** «Кофе» without an amount gets «сколько?» with the amounts you usually pay as buttons. A transfer between currencies gets a question about what arrived.
- **Fixing is as simple as writing.** Edit your message and its entries follow. Or reply to the bot: `450`, `вчера`, `наличные`, `удали`. Right after an entry it works without a reply too: `нет, 450`, `удали`, `верни`. Buttons under a confirmation set the category, the account, the day and the kind.
- **Accounts and categories are filled in.** The account is your default one. Without a default, or in a currency it does not hold, it is the one you used last. The category comes from what the same or a similar note had before.
- **Statements.** Send a CSV file. An unknown format asks once for the column names; then you get a preview of new, duplicate, and skipped lines and write it or drop it.

| Command | What it shows or does |
| --- | --- |
| `/today` `/week` `/month` | Entries of the day, the week by day, the month against the one before. A period can follow: `/week прошлая`, `/month октябрь` |
| `/last` `/find кофе` | Latest entries and search; any of them can be opened and corrected |
| `/undo` `/repeat` | Take back the last thing you wrote: an entry, a limit, a plan or a balance. Write your last entry again, or the one you name: `/repeat кофе` |
| `/accounts` `/limits` `/plans` | Balances, what is left of each limit, bills and expected income |
| `/quick` | Your frequent entries as keys under the message field |
| `/invite` `/people` | A shared ledger: invite, see who is in it, leave |
| `/remind` | Evening reminder, Monday digest, notices about each other's entries |
| `/export` | Entries as a CSV file, all of them or of a period: `/export октябрь` |
| `/app` | Opens the Mini App |
| `/help` | Every form as an example that copies on tap |

## Together

`/invite` gives a personal link to send to one person. They open it, see who invites them, and press a button: from then on you both write to one ledger, from your own chats and in the Mini App, with the same accounts, categories, and history. Nothing changes on the server. The link works once, for three days, and can be revoked. Each person keeps their own default account and reminders, and `/undo` never touches somebody else's entry. A member can leave at any time; the owner can remove one. Entries stay.

## In the Mini App

- **The + button.** An expense, income, refund or transfer: the amount, what it was for, done. The account and the day are filled in, your usual notes and amounts are one tap away, and the category follows the note.
- **Месяц.** What the month cost, next to the same days of the month before. Bills and expected income with one tap for «Оплачено» or «Пришло». Then spending by day, by category with what is left of each limit, and by person. With several currencies the headline is an estimate and is labeled as one, with the exact sums under it.
- **Записи.** Entries by day, with search over the month or everything, and filters by category, account, person and day. Tap one to change anything about it. With a search or filter active, one action categorizes everything found.
- **Счета.** What each account holds. Add, rename, set the balance, choose the default one, move money between them, put one away.
- **Настройки.** People and invitations, regular payments, expected income, limits, categories, reminders, export, home currency and time zone.

Anything you can act on opens in a sheet over the screen, and a finished action is confirmed in a line that goes away by itself, with a way to take it back where that makes sense. The app follows the light or dark theme of your Telegram client. Screens load from a small cache and refresh in the background, so changing tabs or months does not blank the page.

<p align="center">
  <img src="docs/assets/miniapp-month.jpg" alt="Month screen: spending in the home currency next to the month before, exact totals per currency, then bills and expected income with a button to settle each" width="250" />
  <img src="docs/assets/miniapp-add.jpg" alt="Adding an expense: the amount, what it was for with usual notes to pick from, the category, the account and the day" width="250" />
  <img src="docs/assets/miniapp-accounts.jpg" alt="Accounts screen: accounts by currency with what each holds, and a button to add one" width="250" />
</p>
<p align="center"><sub>Screens from <code>pnpm preview</code>, with made-up data.</sub></p>

## What keeps it reliable

- Amounts are integer minor units; currencies are never added together; a transfer is two linked rows outside income and spending.
- A Telegram message is applied once, even if Telegram delivers it again after a restart.
- The process stops cleanly on a release, confirms what it handled, and restarts itself if polling stalls.
- A verified backup is written daily and kept for 14 days. A weekly copy to your own chat can be switched on. Every release takes a backup first.
- Releases are built, tested, booted, and health-checked by the pipeline, and rolled back automatically if the new version does not come up healthy.

## Quick start

Requires **Node.js 22 or 24** and **pnpm 10.34.9**.

```sh
corepack enable
pnpm install --frozen-lockfile

pnpm verify     # format, lint, typecheck, tests, builds
pnpm preview    # the Mini App on a throwaway ledger, no Telegram needed
pnpm scenario   # two made-up people use the built bot against a stand-in Bot API
pnpm smoke      # every screen of the Mini App in Chrome
```

To run your own instance, follow [setup](docs/SETUP.md). Day-to-day operation, backups, restore, and troubleshooting are in [operations](docs/OPERATIONS.md).

## Layout

```text
apps/server        grammY bot, Hono API, backups, scheduled jobs
apps/miniapp       React 19 + Vite + Telegram Mini Apps SDK
packages/domain    Money, transactions, months, plans, FX estimates
packages/db        Drizzle + better-sqlite3, versioned migrations, backups
packages/importers CSV parsing, mapping, preview, duplicate handling
deploy             Production stack, release scripts, pipeline helpers
```

## Boundaries

- The allowlist on the server decides who can own a ledger. Everybody else gets in only by an owner's invitation, up to five invited people per ledger.
- The bot and the interface speak Russian.
- Messages are understood by rules, on your server. They cover everyday phrasing, not every sentence, and when unsure the bot asks.
- Entry is by hand or by CSV. There is no bank connection, and voice messages are not transcribed.
- Home-currency totals are estimates from a daily reference rate ([Rates By Exchange Rate API](https://www.exchangerate-api.com)); stored amounts are never converted.
- Telegram carries your messages and files, and the weekly backup copy if you switch it on. Self-hosting covers the server and the database, not Telegram.
- Access control and signed Mini App launch data are implemented and tested; that is not a security audit.

No open-source license has been selected. All rights reserved.
