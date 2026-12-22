// Opens the built Mini App in a real browser on the throwaway ledger of apps/server/scripts/preview.mjs and
// looks at every screen, as the owner and as an invited person: light and dark, on the narrowest phone and a
// usual one. A screen fails when it logs an error, a request fails, it shows a problem, or something sticks out
// sideways.
//
//   pnpm smoke                                      build, then run
//   node deploy/ci/smoke.mjs --screenshots <dir>    the same without building, keeping a picture of every screen
//
// It uses the installed Chrome. CHROME_PATH points it at another Chromium.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { chromium } from "playwright-core";

import { freePort } from "./app-under-test.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const SCHEMES = ["light", "dark"];
const VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
];
const SETTINGS = "Настройки";
/** Screens that must be there. Every other tab in the navigation is opened as well. */
const TABS = ["Месяц", "Записи", "Счета", SETTINGS];
const ADD = /добавить/i;
/** Buttons in the settings that do something at once, outside of the app, instead of opening a page or a sheet. */
const ACTS = /отправить|exchange rate/i;
const STEP_LIMIT_MS = 10_000;

const { values: options } = parseArgs({ options: { screenshots: { type: "string" } } });
const problems = [];

const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" },
);
try {
  await onPreview([], async (address) => {
    await inEveryLook(address, "ledger", visitScreens);
  });
  await onPreview(["--member"], async (address) => {
    await inEveryLook(address, "member", visitScreens);
  });
  await onPreview(["--fresh"], async (address) => {
    await inEveryLook(address, "setup", (page, look) => inspect(page, look, "first run"));
  });
} finally {
  await browser.close();
}
if (problems.length > 0) {
  console.error(`\nFAILED:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.info("Every screen looks healthy");
}

/** Runs the preview server for the time of `visit`, which gets the address with the signed launch data. */
async function onPreview(variant, visit) {
  const script = "apps/server/scripts/preview.mjs";
  const server = spawn(process.execPath, [script, `--port=${await freePort()}`, ...variant], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await visit(await previewAddress(server));
  } finally {
    server.kill();
    if (server.exitCode === null) await once(server, "exit");
  }
}

async function previewAddress(server) {
  for await (const line of createInterface({ input: server.stdout })) {
    const address = /http:\/\/127\.0\.0\.1\S+/.exec(line)?.[0];
    if (address !== undefined) return address;
  }
  throw new Error("The preview ended before it printed its address. Is the project built?");
}

async function inEveryLook(address, name, visit) {
  for (const colorScheme of SCHEMES) {
    for (const viewport of VIEWPORTS) {
      const look = `${name} ${colorScheme} ${viewport.width}`;
      const context = await browser.newContext({ colorScheme, viewport, locale: "ru-RU", reducedMotion: "reduce" });
      const page = await context.newPage();
      page.setDefaultTimeout(STEP_LIMIT_MS);
      collectErrors(page, look);
      try {
        await page.goto(address);
        await visit(page, look);
      } catch (error) {
        problems.push(`${look}: ${error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 240) : error}`);
        await picture(page, look, "failed");
      }
      await context.close();
      console.info(`looked at ${look}`);
    }
  }
}

function collectErrors(page, look) {
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`${look}: console: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`${look}: ${error.message}`));
  page.on("requestfailed", (request) => {
    problems.push(`${look}: ${request.method()} ${path(request)} failed: ${request.failure()?.errorText}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`${look}: ${path(response)} answered ${response.status()}`);
  });
}

async function visitScreens(page, look) {
  const navigation = page.getByRole("navigation").getByRole("button");
  await navigation.first().waitFor();
  const labels = (await navigation.allInnerTexts()).map((label) => label.trim());
  for (const missing of TABS.filter((tab) => !labels.includes(tab))) problems.push(`${look}: no tab «${missing}»`);
  for (const label of labels.filter((text) => /\p{L}/u.test(text) && !ADD.test(text))) {
    const tab = page.getByRole("navigation").getByRole("button", { name: label });
    await tab.click();
    if ((await tab.getAttribute("aria-current")) !== "page") problems.push(`${look}: «${label}» did not open`);
    await inspect(page, look, label);
    if (label === SETTINGS) await visitSettings(page, look);
  }
  await visitAddSheet(page, look);
}

/** Presses every row of the settings, so a page added there later is looked at too. A row that opens nothing fails. */
async function visitSettings(page, look) {
  const rows = page.locator("main").getByRole("button").filter({ hasNotText: ACTS });
  const back = page.locator("main").getByRole("button", { name: "Назад" });
  const names = (await rows.allInnerTexts()).map((text) => text.trim().split("\n")[0]);
  let pages = 0;
  for (const [index, name] of names.entries()) {
    await rows.nth(index).click();
    await back.or(page.locator("dialog[open]")).waitFor();
    await inspect(page, look, `${SETTINGS} ${name}`);
    if (await back.isVisible()) {
      pages += 1;
      await back.click();
      await back.waitFor({ state: "hidden" });
    } else {
      await closeSheet(page);
    }
  }
  if (pages === 0) problems.push(`${look}: no pages behind «${SETTINGS}»`);
}

/** The button that adds an entry belongs to the app, not to a screen, so it is looked for outside `main`. */
async function visitAddSheet(page, look) {
  const add = page.getByRole("button", { name: ADD }).and(page.locator("button:not(main button)"));
  if ((await add.count()) === 0) {
    problems.push(`${look}: no button to add an entry`);
    return;
  }
  await add.first().click();
  await page.locator("dialog[open]").waitFor();
  await inspect(page, look, "add");
  await closeSheet(page);
  await checkUnsaved(page, look, add.first());
}

async function closeSheet(page) {
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
}

/** What was typed goes away only by the answer to a question, however often the sheet is asked to close. */
async function checkUnsaved(page, look, add) {
  const sheet = page.locator("dialog[open]");
  await add.click();
  await sheet.getByRole("textbox").first().fill("12");
  for (let attempt = 0; attempt < 3; attempt += 1) await page.keyboard.press("Escape");
  await page.mouse.click(4, 4);
  const question = sheet.getByRole("alert");
  await question.waitFor();
  await picture(page, look, "unsaved");
  await question.getByRole("button").last().click();
  await sheet.waitFor({ state: "hidden" });
}

async function inspect(page, look, screen) {
  await page.locator("main").waitFor();
  await page.locator('[aria-busy="true"]').first().waitFor({ state: "detached" });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const text = await page.locator("main").innerText();
  if (text.trim() === "") problems.push(`${look}: «${screen}» is empty`);
  for (const alert of await page.getByRole("alert").allInnerTexts()) {
    problems.push(`${look}: «${screen}» shows a problem: ${alert.replace(/\s+/g, " ")}`);
  }
  for (const element of await page.evaluate(findOverflow)) {
    problems.push(`${look}: «${screen}» is wider than the screen: ${element}`);
  }
  await picture(page, look, screen);
}

/**
 * Runs in the page. Names what sticks out of the viewport sideways, even when the page hides it.
 * Rows that scroll or clip on purpose are fine.
 */
function findOverflow() {
  const width = document.documentElement.clientWidth;
  const contained = (element) => {
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowX !== "visible") return true;
    }
    return false;
  };
  const found = [...document.body.querySelectorAll("*")].filter((element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && (box.right > width + 1 || box.left < -1) && !contained(element);
  });
  const names = found.slice(0, 3).map((element) => {
    const { left, right } = element.getBoundingClientRect();
    return `<${element.localName} class="${element.className}"> from ${Math.round(left)} to ${Math.round(right)}`;
  });
  if (names.length === 0 && document.documentElement.scrollWidth > width) names.push("the page scrolls sideways");
  return names;
}

async function picture(page, look, screen) {
  if (options.screenshots === undefined) return;
  const name = `${look} ${screen}`.replaceAll(" ", "-");
  await page.screenshot({ path: join(options.screenshots, `${name}.png`), fullPage: false });
}

function path(source) {
  // Launch data sits in the fragment, never in the path.
  return new URL(source.url()).pathname;
}
