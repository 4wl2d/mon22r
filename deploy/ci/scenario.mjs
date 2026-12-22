// An evening with the built application: two people, one ledger, a crash and a release in the middle.
// It talks to the bot through a stand-in Bot API and reads the ledger through the Mini App's API, so it covers
// what unit tests cannot: the packaged build, real polling, real restarts. No network, no real token.
//
//   pnpm scenario                                      build, then run against apps/server/dist
//   node deploy/ci/scenario.mjs                        the same without building
//   node deploy/ci/scenario.mjs --without invitation   leave a part out
//   node deploy/ci/scenario.mjs --image <tag> --version <commit>    against an image, as the pipeline does
//
// To change what is checked, edit `parts`: each step says who does what and what the answer must match.
// An answer matches as the person reads it (no markup, every space a plain one) or as it was sent, which is
// how links and button data are found.
import { parseArgs } from "node:util";

import { AppUnderTest } from "./app-under-test.mjs";
import { StubTelegram } from "./stub-telegram.mjs";

const ANSWER_LIMIT_MS = 10_000;

const owner = { id: 42, first_name: "Анна" };
const guest = { id: 43, first_name: "Борис" };
const stranger = { id: 44, first_name: "Вера" };

const telegram = new StubTelegram();
const invitation = new RegExp(`https://t\\.me/${telegram.username}\\?start=(join_[\\w-]+)`);
const anything = /./;

const parts = {
  setup: [
    says(owner, "/start", /валют/iu),
    presses(owner, /^h:RSD$/, /пояс/iu),
    presses(owner, /^z/, /счета/iu),
    presses(owner, /^y/, /готово/iu),
  ],
  entries: [
    says(owner, "купил кофе за 350", /350 RSD.*кофе/iu),
    says(owner, "/month", /350/),
    says(owner, "/help", /кофе/iu),
    says(stranger, "кофе 100", /личный бюджет/iu),
    ledgerHolds(owner, [350]),
    ledgerIsClosedTo(stranger),
  ],
  invitation: [
    says(owner, "/invite", invitation),
    says(guest, opensInvitation, anything),
    presses(guest, /^j\./, anything),
    says(guest, "такси 1200", /1 200 RSD.*такси/iu),
    ledgerHolds(owner, [350, 1200]),
    ledgerHolds(guest, [350, 1200]),
    // The link has been used up.
    says(stranger, opensInvitation, anything),
    ledgerIsClosedTo(stranger),
  ],
  restarts: [
    // Telegram did not hear that the entry was handled, so it delivers the message once more.
    restarts("crash", "купил кофе за 350"),
    ledgerIsUnchanged(owner),
    restarts("stop"),
    ledgerIsUnchanged(owner),
    says(owner, "обед 900", /900 RSD.*обед/iu),
    says(owner, "/undo", /отмен/iu),
    ledgerIsUnchanged(owner),
  ],
};

/** A person writes, and an answer must match. `text` can be a function of what was matched before. */
function says(person, text, answer) {
  return {
    title: `${person.first_name}: ${typeof text === "string" ? text : "opens the invitation"}`,
    async run(state) {
      const since = telegram.calls.length;
      telegram.say(person, typeof text === "string" ? text : text(state));
      const match = await answerTo(person, since, answer);
      if (answer === invitation) state.join = match[1];
    },
  };
}

function opensInvitation({ join }) {
  return `/start ${join}`;
}

/** A person presses the newest button whose data matches `data`. */
function presses(person, data, answer) {
  return {
    title: `${person.first_name} presses ${data}`,
    async run() {
      const since = telegram.calls.length;
      const { message, button } = newestButton(person, data);
      telegram.press(person, message, button.callback_data);
      await answerTo(person, since, answer);
    },
  };
}

/** The Mini App shows this person exactly these amounts for the current month, in any order. */
function ledgerHolds(person, amounts) {
  return {
    title: `${person.first_name} sees ${amounts.join(" and ")} in the Mini App`,
    async run(state, app) {
      state.amounts = amounts;
      await compareLedger(app, person, amounts);
    },
  };
}

/** The same amounts as at the last `ledgerHolds`: nothing lost, nothing twice. */
function ledgerIsUnchanged(person) {
  return {
    title: `${person.first_name} sees the same entries`,
    run: (state, app) => compareLedger(app, person, state.amounts),
  };
}

function ledgerIsClosedTo(person) {
  return {
    title: `${person.first_name} is refused by the Mini App's API`,
    async run(_state, app) {
      const { status } = await app.get("/api/me", person);
      if (status !== 403) throw new Error(`The API answered ${status} instead of 403`);
    },
  };
}

/** `how` is `stop`, the way a release does it, or `crash`. A message named here is delivered again afterwards. */
function restarts(how, deliveredAgain) {
  return {
    title: `restart after a ${how}`,
    async run(_state, app) {
      await app[how]();
      const updateId = deliveredAgain === undefined ? 0 : telegram.deliverAgain(deliveredAgain);
      await app.start();
      await until(
        () => telegram.confirmed > updateId || updateId === 0,
        () => "The message delivered again was not handled",
      );
    },
  };
}

async function compareLedger(app, person, expected) {
  const month = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Belgrade" }).slice(0, 7);
  const response = await app.get(`/api/transactions?month=${month}`, person);
  if (!response.ok) throw new Error(`The API answered ${response.status}`);
  const { transactions } = await response.json();
  const inOrder = (amounts) => amounts.toSorted((left, right) => left - right).join(", ");
  const found = inOrder(transactions.map((entry) => entry.amountMinor / 100));
  if (found !== inOrder(expected)) throw new Error(`The ledger holds [${found}] instead of [${inOrder(expected)}]`);
}

async function answerTo(person, since, pattern) {
  let match = null;
  await until(
    () => {
      for (const { body } of telegram.answers(person.id, since)) {
        match ??= pattern.exec(readable(body.text)) ?? pattern.exec(JSON.stringify(body));
      }
      return match !== null;
    },
    () => {
      const heard = telegram.answers(person.id, since).map(({ body }) => `  «${readable(body.text)}»`);
      return `No answer matched ${pattern}. The bot said:\n${heard.join("\n") || "  nothing"}`;
    },
  );
  return match;
}

function newestButton(person, data) {
  const seen = [];
  for (const { body, message } of telegram.answers(person.id).reverse()) {
    for (const button of (body.reply_markup?.inline_keyboard ?? []).flat()) {
      if (data.test(button.callback_data ?? "")) return { message, button };
      seen.push(`${button.text} (${button.callback_data ?? "no data"})`);
    }
  }
  throw new Error(`No button matches ${data}. Buttons so far: ${seen.join(", ") || "none"}`);
}

function readable(html) {
  const plain = html
    .replace(/<[^<]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  return plain.replace(/\s+/gu, " ");
}

async function until(done, problem) {
  const deadline = Date.now() + ANSWER_LIMIT_MS;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(problem());
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** What the application must do before anybody writes to it. */
async function checkFront(app) {
  const page = await app.get("/");
  if (!page.ok) throw new Error(`The Mini App page answered ${page.status}`);
  if (!page.headers.has("content-security-policy")) throw new Error("The page has no content security policy");
  const { status } = await app.get("/api/me");
  if (status !== 401) throw new Error(`The API answered ${status} without launch data`);
}

/** The bot confirmed the last update before it left, and sent nothing Telegram would have refused. */
function checkConversation() {
  if (telegram.confirmed !== telegram.lastUpdateId + 1) {
    throw new Error(`Updates are confirmed below ${telegram.confirmed}, the last one is ${telegram.lastUpdateId}`);
  }
  if (telegram.refusals.length > 0) throw new Error("Telegram would have refused a message");
}

const { values: options } = parseArgs({
  options: {
    image: { type: "string" },
    version: { type: "string", default: "scenario" },
    without: { type: "string", multiple: true, default: [] },
  },
});
const unknown = options.without.filter((name) => !Object.hasOwn(parts, name));
if (unknown.length > 0) throw new Error(`Unknown part: ${unknown.join(", ")}. Parts: ${Object.keys(parts).join(", ")}`);

const app = new AppUnderTest({ image: options.image, version: options.version, ownerId: owner.id });
let current = "start";
try {
  await app.prepare(await telegram.start(options.image === undefined ? "127.0.0.1" : "0.0.0.0"));
  await app.start();
  await checkFront(app);
  const state = {};
  for (const [name, steps] of Object.entries(parts)) {
    if (options.without.includes(name)) continue;
    console.info(name);
    for (const step of steps) {
      current = step.title;
      await step.run(state, app);
      console.info(`  ok  ${step.title}`);
    }
  }
  current = "the last stop";
  await app.waitForOwnProbe();
  await app.stop();
  checkConversation();
  console.info("Scenario passed");
} catch (error) {
  console.error(`\nFAILED at «${current}»: ${error instanceof Error ? error.message : error}\n`);
  if (telegram.refusals.length > 0) console.error(`Telegram would refuse:\n${telegram.refusals.join("\n")}\n`);
  console.error(`Application log:\n${await app.log()}`);
  process.exitCode = 1;
} finally {
  await app.cleanUp();
  telegram.stop();
}
