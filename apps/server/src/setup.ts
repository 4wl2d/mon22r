import { createUser, getUserByTelegramId, type Mon22rDb, readUserFlags, updateStoredUser } from "@mon22r/db";
import { DEFAULT_TIME_ZONE, LedgerError, type User } from "@mon22r/domain";
import { type Context, InlineKeyboard } from "grammy";

import { action } from "./callbacks.js";
import { say, settle } from "./chat.js";
import { buttons, CURRENCY_CHOICES, text } from "./copy.js";
import { awaitingStep, decideOnboarding, type OnboardingStep } from "./onboarding.js";
import { createStarterSet } from "./starter.js";

type Step = Exclude<OnboardingStep, "ready">;

/** The three questions a new owner answers, by buttons or in words. Each answer is stored before the next one. */
export function createSetup(input: { readonly db: Mon22rDb; readonly appKeyboard: InlineKeyboard | undefined }) {
  const { db, appKeyboard } = input;

  async function ask(ctx: Context, step: Step): Promise<void> {
    if (step === "currency") await say(ctx, text.askCurrency, currencyKeyboard());
    else if (step === "timezone") await say(ctx, text.askTimeZone, timezoneKeyboard());
    else await say(ctx, text.askAccounts, accountsKeyboard());
  }

  async function saveCurrency(ctx: Context, telegramId: number, homeCurrency: string): Promise<void> {
    let user = getUserByTelegramId(db, telegramId);
    if (user === null) {
      try {
        user = createUser(db, { telegramId, homeCurrency, timeZone: DEFAULT_TIME_ZONE });
      } catch (error) {
        if (!(error instanceof LedgerError) || error.code !== "conflict") throw error;
        user = getUserByTelegramId(db, telegramId);
        if (user === null) throw error;
      }
    } else {
      user = updateStoredUser(db, user.id, { homeCurrency });
    }
    updateStoredUser(db, user.id, { onboardingStep: "timezone" });
    await ask(ctx, "timezone");
  }

  async function saveTimeZone(ctx: Context, user: User, timeZone: string): Promise<void> {
    updateStoredUser(db, user.id, { timeZone, onboardingStep: "accounts" });
    await ask(ctx, "accounts");
  }

  async function finish(ctx: Context, user: User, create: boolean): Promise<void> {
    if (create) createStarterSet(db, user);
    updateStoredUser(db, user.id, { onboardingStep: null });
    await say(ctx, `${create ? text.accountsCreated : text.accountsSkipped}\n\n${text.help}`, appKeyboard);
  }

  return {
    ask,

    /** The question an owner's ledger is waiting on. */
    stepOf(user: User | null): OnboardingStep {
      const onboardingStep = user === null ? null : (readUserFlags(db, user.id)?.onboardingStep ?? null);
      return awaitingStep({ userExists: user !== null, onboardingStep });
    },

    async greet(ctx: Context, step: Step): Promise<void> {
      if (step === "currency") await say(ctx, text.start, currencyKeyboard());
      else await ask(ctx, step);
    },

    /** An answer typed as text. */
    async answer(ctx: Context, telegramId: number, user: User | null, step: Step, message: string): Promise<void> {
      const decision = decideOnboarding(step, message);
      if (decision.type === "save-currency") return saveCurrency(ctx, telegramId, decision.homeCurrency);
      if (user === null) {
        await say(ctx, text.invalidCurrency, currencyKeyboard());
        return;
      }
      if (decision.type === "save-timezone") return saveTimeZone(ctx, user, decision.timeZone);
      if (decision.type === "finish") return finish(ctx, user, decision.createStarterAccounts);
      if (step === "currency") await say(ctx, text.invalidCurrency, currencyKeyboard());
      else if (step === "timezone") await say(ctx, text.invalidTimeZone, timezoneKeyboard());
      else await say(ctx, text.needYesOrNo, accountsKeyboard());
    },

    /** A pressed button. It is ignored when setup has moved past its question. */
    async press(ctx: Context, telegramId: number, user: User | null, step: OnboardingStep, data: string) {
      const currency = CURRENCY_BUTTON.exec(data)?.[1];
      if (currency !== undefined) {
        const decision = decideOnboarding("currency", currency);
        if (step !== "currency" || decision.type !== "save-currency") return;
        await settle(ctx, text.currencyChosen(decision.homeCurrency));
        await saveCurrency(ctx, telegramId, decision.homeCurrency);
        return;
      }
      if (user === null) return;
      if (data === action.keepTimeZone && step === "timezone") {
        await settle(ctx, text.timeZoneChosen(DEFAULT_TIME_ZONE));
        await saveTimeZone(ctx, user, DEFAULT_TIME_ZONE);
      } else if ((data === action.createAccounts || data === action.skipAccounts) && step === "accounts") {
        const create = data === action.createAccounts;
        await settle(ctx, text.accountsChosen(create));
        await finish(ctx, user, create);
      }
    },
  };
}

const CURRENCY_BUTTON = /^h:([A-Z]{3})$/;

export function isSetupButton(data: string): boolean {
  const single: readonly string[] = [action.keepTimeZone, action.createAccounts, action.skipAccounts];
  return CURRENCY_BUTTON.test(data) || single.includes(data);
}

function currencyKeyboard(): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  for (const currency of CURRENCY_CHOICES) keyboard.text(currency, `h:${currency}`);
  return keyboard;
}

function timezoneKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text(buttons.keepTimeZone, action.keepTimeZone);
}

function accountsKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text(buttons.createAccounts, action.createAccounts)
    .text(buttons.skipAccounts, action.skipAccounts);
}
