# Architecture

A TypeScript pnpm workspace: a Telegram bot and a React Mini App sharing one ledger. In production it is one Node process and one SQLite file, with Caddy in front for HTTPS.

## Where things are

| Path | Responsibility |
| --- | --- |
| `apps/server/src/main.ts`, `service.ts` | Process entry and lifecycle: start, signals, fatal exits; database, HTTP, bot, and jobs wired together. |
| `apps/server/src/bot.ts` | Routes every Telegram update: access, setup, words, replies, edits, buttons, commands. |
| `apps/server/src/phrases.ts`, `language/`, `guess.ts`, `intents.ts` | Reading a message: what it asks for, as data. Nothing here touches the database. |
| `apps/server/src/capture.ts`, `correct.ts`, `wallet.ts`, `entries.ts` | Applying what was read: new entries, corrections and edits, the choice of account, the one path that records an entry for the chat and the API. |
| `apps/server/src/conversation.ts`, `answers.ts`, `settings.ts` | What the bot has asked and is waiting to hear, what was just written, short answers such as yes and not yet, and the way back from a changed limit, plan or balance. In memory. |
| `apps/server/src/sharing.ts`, `shown.ts` | Invitations, joining, leaving, telling people about each other's entries, and keeping earlier messages true after a change. |
| `apps/server/src/entry-view.ts`, `capture-view.ts`, `views/`, `copy.ts`, `format.ts` | Everything the bot says: confirmations with their buttons, the screens behind commands, texts and amounts. |
| `apps/server/src/setup.ts`, `statements.ts`, `imports.ts` | First-run questions, and CSV statements in the chat. |
| `apps/server/src/http.ts`, `api/`, `auth.ts`, `month-view.ts` | Mini App API, launch-data check, and the month summary both the API and `/month` use. |
| `apps/server/src/jobs.ts`, `reminders.ts`, `backup.ts`, `fx.ts`, `notify.ts`, `health.ts` | Scheduled work, reminders and the weekly digest, backup and restore, reference rates, owner alerts, liveness. |
| `apps/server/src/tools.ts`, `healthcheck.ts` | Operations commands and the container health probe. |
| `apps/miniapp/src` | Screens (month, entries, accounts, settings, setup), the sheets for adding and editing, shared components and the stylesheet, the API client with response validation, a small read cache, Telegram integration. |
| `packages/domain/src` | Money parsing, transaction rules, calendar months in a time zone, totals, income expectations, FX estimates. |
| `packages/db/src` | SQLite connection, schema, migrations, repository functions scoped to a ledger, people and invitations, backup primitives. |
| `packages/importers/src` | CSV parsing, column mapping, preview classification, statement-line commit. |
| `deploy/` | Production stack, proxy configuration, release scripts, the pipeline's stand-in Bot API. |

## Runtime

```text
Telegram chat ── long polling ──> grammY ── access ──> setup / reading and applying / CSV import
                                                              │
Telegram Mini App ── HTTPS ──> Caddy ──> Hono /api/* ── signed launch data + access
                                                              │
                                             repository functions, scoped to the ledger
                                                              │
                                                  domain rules + SQLite (WAL)
```

One process does everything, so there is no coordination to get wrong: updates are handled one at a time and SQLite calls are synchronous. Because one slow Bot API call would hold up every update behind it, calls have a 50-second limit and are retried at most twice, a few seconds apart. Notices to other people and redraws of earlier messages do not hold it up: they go out in the background, one after another.

**Start.** Read settings, open the database, apply pending migrations, start HTTP, set the bot's menu button and commands, start polling, start the job timer.

**Stop.** On SIGTERM the process stops the jobs, stops the bot (which confirms the handled updates with Telegram), closes HTTP, checkpoints the write-ahead log into the main file, and exits 0. A stop that takes longer than eight seconds exits non-zero.

**Failure.** Fatal conditions — polling refused or ended, an uncaught error, a poll loop silent for three minutes — are logged, reported to the owner at most once per half hour, and end the process with a non-zero code. Docker's restart policy starts it again. A flag in the database tells the next start that the previous run did not stop cleanly, and the owner is told.

## Access

Who may use the bot and the Mini App is one question, answered by `hasAccess` for both: a person is let in when their numeric Telegram ID is on the server's allowlist, or when they were invited into the ledger of somebody who is. Taking an owner off the allowlist closes the ledger for everyone they invited.

- The bot checks the sender before anything else and ignores group chats. The only thing it does for anybody else is open an invitation and take the answer to it.
- `/api/*` requires `Authorization: tma <launch data>`. The signature is checked with the bot token, and launch data older than 24 hours is refused: both answer 401. A person whose signature is right but who has no access gets 403 with the code `no_access`, and the app then says so instead of offering to try again.
- Every repository function takes the ledger's internal ID and filters by it. Tests exercise one person's requests against another ledger's rows.
- Request bodies are limited to 256 KB and validated field by field. Currency codes must be ISO 4217 codes the runtime knows.
- Responses carry a content security policy that allows only this origin's scripts and framing by Telegram's web clients, plus `nosniff`, HSTS, and `no-referrer`. API answers are `no-store`; hashed assets are cached for a year; the page itself is revalidated.
- `/healthz` is public and reveals only liveness, the version, and the time of the last backup.

These are implemented and tested controls, not an audit.

## A shared ledger

A ledger belongs to one row in `users`, its **owner**. Other people are **members**: a row in `people` that points at the ledger they joined. There is no copy and no synchronization, because everyone works with the same rows. `transactions.created_by` keeps who wrote an entry; entries from before sharing have none and count as the owner's.

**Invitation.** Telegram gives a bot no way to write to somebody who never opened it, so the invitation is a deep link: `https://t.me/<bot>?start=join_<token>`. The owner sends it through Telegram's own share sheet. Whoever opens it sees who invites and what joining means, and joins with a button.

- The token is 24 random bytes. The database stores only its SHA-256, and it is never logged.
- It works once and for three days, and the owner can revoke it. A ledger holds up to five members besides the owner.
- Joining does not touch a ledger the person already has. Theirs is put aside and opens again when they leave. Somebody whose own ledger is shared with others cannot join another one.

**Roles.** Members see everything and can add, change and delete any entry, account, category, limit and plan. Only the owner invites and removes people and changes the home currency and time zone. A member can leave. What they wrote stays, with their name.

**Personal.** Each person has their own default account, reminders, and choice to be told about the others' entries. Without a default account, an entry goes where the person's own last one in that currency went, since two people rarely pay from the same card. `/undo` removes only one's own latest entry.

## Ledger rules

Money is an integer count of minor units with a currency code. Amounts are positive; direction and kind carry the meaning.

- Kinds: expense, income, refund, transfer. A transfer is two linked rows written in one database transaction and counted in neither income nor spending. A refund lowers spending in its category.
- Totals are kept per currency. Month boundaries are computed in the user's time zone and queried as UTC instants.
- The home-currency figure is an estimate from the latest stored rate of each pair. It is labeled as one, and stored amounts are never rewritten. With a rate missing, the estimate is omitted.
- Removing a transaction that had closed an income line reopens that line by the removed amount.

## Understanding a message

Reading and applying are separate. The reader (`readMessage`) turns text into a list of items (`intents.ts`): an entry, a transfer, a plan, a limit, a question, a command. It is a pure function of the text, the time, and the names of the person's accounts and categories. Applying (`applyMessage`) checks each item against the ledger and writes it.

The reader is deterministic. It knows Russian word forms, ways to write amounts, days and currencies, and the names in the ledger, and it does not call any outside service: a ledger should not send its contents anywhere, and the same text should always mean the same entry. What it cannot settle it does not guess.

- **One message, several entries.** Lines and lists are separate items (`pieces.ts`). Each stands on its own: what was understood is written, the rest is quoted back. One name with a sum for each of several days (`обед пн 650 вт 700`, `by-day.ts`) or accounts (`продукты 500 налом, 700 картой`, `by-account.ts`) is an entry for each of them.
- **Which way the money went.** The clause that holds the amount decides (`clauses.ts`, `kinds.ts`): `зарплата пришла, купила сапоги 7800` is spending. A clause without an amount only gives context: it names the entry or the person when the clause with the amount does not (`приходил мастер, отдала 5000`). Money that went the other way inside of an entry, as in `обед 1800 (Петя вернул 900)`, is an entry of its own (`apart.ts`), and when its amount is not said, `половину вернул Саша`, the bot asks for it.
- **Said once.** A day, a month, an account, a category, a `#tag`, a currency, `доходы`, `мне вернули`, `каждый месяц` or `жду` said above some entries, or at the beginning of one, holds for the next ones until something of the same sort is said again (`headings.ts`). A last line that says only a day or an account is about the entries above it. A beginning that keeps the first entry out of the ledger, such as `завтра` or `надо купить`, does the same to the others. A shop, a trip or a kind of purchases (`Прочее`) without a price above a list is its title, and so is any other name that ends with a colon or that a total confirms. Otherwise the bot asks for its price.
- **Totals.** An amount called a total, or equal to the sum of the entries around it, is not written (`totals.ts`). When a stated total differs from the sum, or an entry in another currency or without an amount keeps it from being checked, the bot says so. A total sent on its own after the entries (`итого 1150`, `за неделю 5000`) is compared with them and with the period it names, and not written either (`language/recounts.ts`). `Потратил 1150` may be an entry without a name, so it counts as a total only when it adds up. `Всего с карты 1150` may count the entries of that account alone. Only money that went the same way adds up: `получил 5000` above what it was spent on stays an income. A discount and change are not spent, and `из них алкоголь 1200` is a part of the entry before it, so they are not written, and the bot says that too. A total after one thing and its discount, `куртка 1000, скидка 200, итого 800`, is the price of that thing.
- **Not an entry.** What did not happen (`зп не пришла`, `купил бы`), a question, an advertisement, an address with a street word or a postcode, a phone number or a code is answered with a hint, even though it holds a number: a second message costs less than a wrong balance. So is what somebody else paid (`Лена заплатила за меня 900`), and `алименты 15000`, which may have come as well as gone.
- **Mistyped words.** One wrong letter in the few long words that decide the direction, the day or the account (`зарплта`, `вренули`, `вчерв`) is mended (`typos.ts`), unless it makes another word (`заплата`, `полечил`). Nothing else is guessed, and the note keeps what was typed.
- **Something is missing.** An entry without an amount, a transfer between currencies without the arrived amount, an unknown or ambiguous account: the bot asks, offers likely answers as buttons, and finishes the entry with the reply. Of a transfer, a plan, a payment or a limit without its amount (`снял наличные`, `жду зарплату`) the bot keeps the words and reads them again together with the answer. When it has just said that a balance or a limit is not set, a number alone sets it. When several lines of one message lack something, it asks about them one after another, comes back to them after an answer to only one of them (`булка 120`) or a question about another entry in between, and says what is left when the person goes on to something else. A question lives in memory: for ten minutes any message can answer it, and for a day a button or a reply can. Only a sum with words that go with it (`это 350`, `350 за двоих`, `2 шт 350`) is an answer: what is complete by itself, such as `снял 5000` or `в лидле 3400`, is an entry of its own. The answer may bring more than was asked (`350, такси 800`, or `350, такси`, which leads to the next question). `По 350` about `кофе и булка` is a price of each, as in one message, and `350 120` or `350,120` about two things may be one number or two, so the bot asks for one. And `картой`, `это было вчера`, `вчера ездил` or `нет, чай` change the entry that waits while the question stays open. A question to the bot in between, `спасибо` or `/today` does not close it. A restart forgets it.
- **A question is not an entry.** A message that asks something is answered from the ledger or with a hint, and never written, even when it holds an amount: `за что списали 990` looks that amount up, and `траты больше 5000` lists what is above it. A question after an entry, as in `кофе 350, сколько осталось на кафе?`, is answered once the entry is written, and one before it, as in `какой остаток? кофе 350`, does not hide the entry. `А на такси?` after a question asks the same about taxis, for the same days.
- **Which account.** One named in the text wins. `С карты` and `на счёт`, when no account is called that, mean the person's usual one unless it is cash. An account that is named and is not there (`с альфы`, `наличными`) is asked about, never replaced by the usual one. So is a name that several accounts share, unless the usual one is among them. Otherwise an amount without a currency goes to the person's default account, in its currency; without a default, to the home currency. What a person says was spent right after a withdrawal in the same message (`снял 10000, потратил 3000 на рынке`) is paid in that cash. For a currency, the choice is: the default account if it holds that currency, else the account of the person's last hand-entered line in it, else of anyone's, else the oldest active one.
- **Which category.** From the surest sign to the weakest: a `#tag`, which creates the category if needed; a category named in the text; the category last used for the same note, an indexed lookup regardless of history size; and for spending a guess from similar notes and common words, made only when it points to exactly one existing category. `Еда` is a word for several of them: `сколько на еду` adds up `Продукты` and `Кафе`, and `лимит на еду` asks for one of the two, unless a category is called so.
- **Transfers.** Accounts are named by any part of their name; several matches are narrowed by currency or asked about. A side the text leaves open (`вывел 5000 с карты`) is asked about too. Money sent to somebody else's card is spent, and paying off an own credit card is a transfer. Between currencies the arrived amount is required, and asked for when it is missing, because guessing a rate would put a wrong number in the ledger.
- **Which day.** Words are read as of the moment the message was sent, so a message that waited for a stopped server still lands on its own day. A date without a year is the latest such day, unless it comes within a month, or later this year and nearer than it was last year: then it is still ahead and nothing is written.
- **What has not happened.** `Куплю телефон 45000` and `надо заплатить за интернет` write nothing: the answer says how to set up a payment and to write the entry once it is made. Money that others are to bring, `Саша вернёт 5000 в пятницу`, is an expected income. Debts are not kept: `Коля должен 2000` is answered with how to write them once the money moves. `Аренда теперь 70000` about a payment that comes back every month is answered with how to change it.
- **Exactly once.** The ledger write and a record of the Telegram update ID share one SQLite transaction. An update delivered again after a restart is answered with "already processed" and writes nothing.

**Corrections.** `message_links` remembers what a chat message has to do with the ledger, in one of three roles:

- `source` is a person's message, kept line by line with the text of each line and the entry it became, if any;
- `reply` is the bot's confirmation, with every entry it shows;
- `about` is any other message that concerns one entry: a correction, an answer to a question, a hint from the bot.

A reply to any of them corrects the entry (`readCorrection`). Editing a message makes its entries follow the text: the new lines are paired with the old ones, by text first, then by name and price, and only what differs between the two is changed. So a line that stayed the same keeps what was done to its entry with buttons since, and stays cancelled if it was cancelled. An entry whose line is gone is removed only when the rest of the new text was understood; otherwise the bot says that it was left alone. A heading counts as part of every line it holds for: changing `вчера:` to `позавчера:` moves them all. The old text is remembered in memory for that. A line that has lost its sum keeps the one it had. A missing account, currency or arrived amount is asked about, and the old entry stays until the answer. A reply about a cancelled entry, or about no entry at all, changes nothing: `удали` never falls through to the latest entry. Links are removed after ninety days. A confirmation without them still says by its buttons which entry it is about, so a reply to it works as before.

What a reply can say (`language/corrections.ts`):

- **The new value.** A sum, a day, an account, a category, a name. What the entry says now may stand beside it: of `не 350, а 450`, `кафе, не продукты` and `замени кофе на чай` only the new part counts. The words of the request never become the note.
- **A difference.** `ещё 50`, `увеличь на 100`, `на 50 дешевле` are added to the sum or taken from it, exactly, in minor units. This is done only when the whole reply is understood. `+50`, `+ чаевые 50`, percents, another currency and an exchange, which has two sums, get a hint to write the whole new sum. So does a difference in a reply that is edited later, because the old one is already in the sum.
- **A category.** Its name is what stands after the word `категория`; without a name nothing changes. A kind of purchase that has no category of its own, such as `обувь`, files the entry when one category covers it, and never renames it.
- **That the entry should go.** `удали`, `этого не было`, `передумал`, `записал два раза`. `Вернул` is no such request: whether the money came back or the entry was wrong is for the person to say, so the bot offers a refund line to send and `удали`.

**Corrections without a reply.** People also write `нет, 450` as an ordinary message right after an entry. The reader finds such messages by their form (`language/fixes.ts`): a word that takes something back at the start (`нет`, `ой`, `точнее`) or after the sum (`450, ошиблась`), a contrast (`не 350, а 450`), an order (`исправь на 450`), a removal (`кофе 350 удали`), words that point at an entry without naming it (`это было вчера`), the name or the sum of an entry just written with something new about it (`кофе стоил 450`, `со скидкой 300`, `language/restated.ts`), or an account or a category alone (`наличными`, `в подарки`). None of these is written as a new entry, except `кофе 450 вместо 350` with no such coffee nearby, which is a discount. The bot applies one only when a single entry can be meant:

- the entry was written or changed in this chat, by this person, in the last ten minutes and in one of the last ten messages. This is kept in memory, so after a restart nothing is recent;
- if the message says a name or the old sum (`кофе не 350, а 450`), exactly one of those entries fits it;
- otherwise the entry is the latest thing written: one entry, still in the ledger, and not followed by a limit, a plan or a balance.

The answer then shows how the entry was as well as how it is, and it can be corrected again. In every other case nothing changes, and the bot asks for a reply to the entry. Right after a limit, a plan or a balance it asks to change the message that has set it. `Ой, такси 450` after a coffee may be a purchase of its own, so the hint carries `такси 450`, ready to send, and so does the one after `это был чай за 400`. When the latest message holds several entries, the hint says how to change them all. Three more limits keep the ledger right. `Была у врача 6000` tells where the money went, not what the entry before it should be, so it is always a new entry. A bare `450`, `ещё 50` or `добавь 50` stays a new entry, because that is how people list purchases. And a sentence that may describe the day as well as the entry, such as `не покупал`, removes nothing without `это`.

A message that corrects itself is one entry (`language/mending.ts`): `кофе 350, точнее 450`, `вчера, точнее позавчера, такси 800`. A question that waits for a sum takes `нет, 450` as its answer.

**Undo.** `/undo` and the button remove the entry (both legs of a transfer) and say what was removed. `/undo` skips imported lines. Sent in reply to a message, `/undo` and `/repeat` are about the entry of that message. `Отмена` right after a removal or a correction may mean that very change, so the bot says how to do either.

`Верни`, `верни как было`, `восстанови кофе` and `ой, случайно удалил` take back what was just removed or corrected in this chat (`restore.ts`): the entry comes back with everything it had, a transfer with both sides, a salary counted in its plan again. A removed entry can be brought back for a day, by its name, its sum or a reply when it is not the latest one; a correction for ten minutes, while nothing was written after it. This is kept in memory. Words that fit nothing taken away, as in `верни долг 500`, write nothing.

A limit, a plan, a regular payment and a stated balance can be taken back too (`settings.ts`): with the button under their confirmation, or with `/undo` as long as the person has no newer entry. The bot remembers in memory what each message changed, compared before and after, so the way back leads to the state before the message however often its text was edited, and a line taken out of the message takes its setting along. After a restart that is forgotten: the button then says it is too late, and the bot names what stays in force. A setting that was changed again since is left alone, and the bot says so.

**Messages follow the ledger.** After an entry is corrected or removed, in the chat or in the Mini App, the bot redraws its earlier messages about it, including the notice in the other person's chat (`shown.ts`). The text is built from the ledger right before each attempt, so a delayed redraw cannot bring an old state back. It names the day as seen from when the message was sent. A message that lists several things stays as it was sent.

**Chat messages.** Every message is sent with Telegram's HTML parse mode: bold for the amount or the title, `<code>` for anything meant to be copied. The wording is in `copy.ts`, sums and escaping are in `format.ts`, and the files that lay a message out (`capture-view.ts`, `entry-view.ts`, `month-summary.ts`, `views/`) add only bold type and line breaks. Every name and note that comes from the ledger goes through `esc` on its way into a message. Button labels and callback answers are plain text. A confirmation's buttons are ordered by need: categories while the entry has none, the other accounts of its currency, an expected income or a regular payment it could count toward, and at the end the way to change anything else and to undo. A button redraws its own message. Callback data is at most 64 bytes, starts with a letter that never changes its meaning (`callbacks.ts`), and carries packed IDs.

## Plans, limits, balances

Income plans are monthly templates, or a single income with its full date, which can be moved to another month until its money has come. Each month they apply to gets its own line with a status: expected, received, partial, skipped. An income or a refund of a similar amount offers to close the matching line; nothing is closed without a tap. A line remembers only the last entry that was matched to it, so when a line was filled by several partial entries, removing an earlier one does not reopen it; set its status by hand in that case.

**Regular payments** are the same idea for spending: a name, an amount and a day. Nothing is recorded by itself. On the day the bot asks whether the payment was made, and a tap records it. An expense written by hand settles it too when it is that payment beyond doubt: it has all the words of the payment's name in any form (`оплата аренды`, `перевёл хозяйке за аренду`), the same currency and about the same amount (`packages/domain/src/payments.ts`). One that only may be the payment, by a part of the name or by the exact amount, is written down with a button that counts it. A month named in the note, `аренда за декабрь`, is the one it settles. Each month's outcome is one row in `regular_payment_months`, whose key makes a second tap harmless.

**Limits** are an amount per category, currency and month. They never block an entry. A confirmation says what is left.

**Balances** are optional. An account stores an opening amount, and its balance is that amount plus everything recorded on it. Telling the bot what an account holds now sets the opening amount to match; entries are not changed and no correcting entry is invented.

## CSV import

```text
file → header → saved column profile, or ask for one
     → preview: new / duplicate / skipped
     → account of the file's currency → confirm → commit
```

Profiles are keyed by the header. Duplicates are recognized by user, profile, and the line's external key, and a unique index enforces that at commit. Commit runs in one transaction and removes the stored preview; previews never committed are deleted after a week. The uploaded file itself is not stored.

## Storage and migrations

SQLite with foreign keys, a five-second busy timeout, and WAL. `schema_migrations` lists applied migrations; pending ones are applied in one transaction at start.

Migrations are append-only and, by default, **additive**: the previous release must keep working on the new schema, so a release can be rolled back without touching data. A migration that breaks that sets `breaksOlderReleases`; the database then stores a compatibility floor in `PRAGMA user_version`, and a build that knows fewer migrations than the floor refuses to start. Tests cover an in-place upgrade from the first release's schema, writes made the way the previous release makes them, and the refusal.

Backups use SQLite's online backup API, are converted to a single file, checked with `PRAGMA integrity_check`, and gzip-compressed. See [operations](OPERATIONS.md#backups).

## Mini App

Four tabs, Месяц, Записи, Счета and Настройки, with adding an entry in the middle of the bar. Everything the chat can write, except a CSV statement, can be written here, through the same functions on the server: entries and transfers, accounts and their balances, categories, limits, regular payments and expected income, invitations. The API is listed at the top of `apps/miniapp/src/api.ts`.

Everything that is created — an entry, an account, a category, a payment, an income — carries an ID chosen by the app when its form opens, so repeating the request after a lost answer returns the row already written. An ID that belongs to another ledger is refused without saying why. An expected income or a regular payment is closed on the server in one step: if somebody has already written it down in the chat, that entry closes it and no second one appears, and the answer says that nothing was created, so the app does not offer to undo another person's entry.

React 19 with Vite. The Telegram SDK supplies launch data, viewport insets as CSS variables, haptics, and external links; nothing is loaded from other origins. The API client validates every answer before use, gives each call a time limit, and retries a failed read once but never a write.

Reads go through a small in-memory cache keyed by month: a screen shows cached data at once and refreshes in the background, and returning from the chat refreshes what is on screen. A field the person has not touched follows the refreshed value, and a form sends only the fields they changed. Opening the app costs two requests; the entries screen costs one.

**Interface.** One stylesheet defines the system: a light and a dark palette as CSS variables, chosen from the Telegram client's theme (the system's outside Telegram) and mirrored onto the client chrome; one accent that marks what can be acted on; surfaces with rows; controls at least 44px tall. Anything that can be changed opens in a sheet, which is a native modal `<dialog>`: focus stays inside, and Escape, the scrim, the close control, and Telegram's back button close it. The sheet sits above the on-screen keyboard through the visual viewport. An action that finishes closes its sheet and is confirmed by a toast. A sheet with unsaved input asks before it closes, and while it asks only the button «Не сохранять» gives the input up. The month headline needs spending and income in the home currency, so the month view carries those two estimates next to the net, and the same estimate of the month before, counted up to the same day, to compare with.

## Delivery

Beside the unit tests, two checks run against the built application: `deploy/ci/scenario.mjs` starts the server with a stand-in Bot API and plays two people who use one ledger, and `deploy/ci/smoke.mjs` opens every screen of the Mini App in Chrome, as the owner and as an invited person.

The pipeline, the release procedure, rollback, and recovery are described in [operations](OPERATIONS.md). In short: the image that passed the tests, the self-check, and a real boot is the file that reaches the server, identified by its SHA-256 and its commit label, and it becomes current only after it reports healthy as that commit.

[Back to README](../README.md) · [Setup](SETUP.md) · [Operations](OPERATIONS.md)
