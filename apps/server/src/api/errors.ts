import { LedgerError } from "@mon22r/domain";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

import { AccessError } from "../auth.js";
import { errorFields, type Logger } from "../log.js";

type RefusalStatus = 400 | 403 | 404 | 409 | 503;

/** An answer whose sentence says more than the general one for its code. */
export class Refusal extends Error {
  readonly status: RefusalStatus;
  readonly code: string;

  constructor(status: RefusalStatus, code: string, sentence: string) {
    super(sentence);
    this.name = "Refusal";
    this.status = status;
    this.code = code;
  }
}

/** Telegram vouches for this person, but there is no ledger they may open: they were never invited, or have left. */
export function noAccess(sentence: string): Refusal {
  return new Refusal(403, "no_access", sentence);
}

/** Turns whatever a handler threw into `{error, code}`. Only unexpected failures are logged. */
export function answerError(error: Error, c: Context, log: Logger): Response {
  if (error instanceof AccessError) return c.json({ error: error.message, code: "unauthorized" }, 401);
  if (error instanceof Refusal) return c.json({ error: error.message, code: error.code }, error.status);
  if (error instanceof LedgerError) {
    return c.json({ error: ledgerMessage(error), code: error.code }, ledgerStatus(error));
  }
  if (error instanceof HTTPException) {
    const tooLarge = error.status === 413;
    return c.json(
      {
        error: tooLarge ? "Слишком большой запрос." : "Запрос не выполнен.",
        code: tooLarge ? "too_large" : "bad_request",
      },
      error.status,
    );
  }
  log.error("request failed", { method: c.req.method, path: c.req.routePath, ...errorFields(error) });
  return c.json({ error: "Ошибка сервера.", code: "internal" }, 500);
}

/**
 * Runs a write under an id the client chose. When the id already belongs to something the write could not return,
 * such as a row of another ledger, the request is refused without saying what holds it.
 */
export function withChosenId<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "SQLITE_CONSTRAINT_PRIMARYKEY") {
      throw new Refusal(409, "conflict", "Не удалось записать. Закройте форму и введите заново.");
    }
    throw error;
  }
}

function ledgerStatus(error: LedgerError): 400 | 403 | 404 | 409 {
  switch (error.code) {
    case "not_found":
    case "account_not_found":
    case "category_not_found":
      return 404;
    case "conflict":
    case "account_in_use":
      return 409;
    case "not_allowed":
      return 403;
    default:
      return 400;
  }
}

/** A sentence the Mini App can show as is. Internal wording stays in the code. */
function ledgerMessage(error: LedgerError): string {
  switch (error.code) {
    case "not_found":
      return "Запись не найдена. Возможно, она уже удалена.";
    case "account_not_found":
      return "Счёт не найден.";
    case "category_not_found":
      return "Категория не найдена.";
    case "conflict":
      return "Такое название уже есть.";
    case "account_in_use":
      return "На этом счёте есть записи. Его можно убрать в архив.";
    case "not_allowed":
      return "Это может сделать только владелец бюджета.";
    case "currency_mismatch":
      return "Валюта счёта не совпадает с валютой записи.";
    case "invalid_currency":
      return "Валюта не распознана.";
    case "invalid_time_zone":
      return "Часовой пояс не распознан.";
    case "invalid_amount":
      return "Сумма не распознана.";
    case "invalid_month":
      return "Месяц указан неверно.";
    default:
      return "Запрос не выполнен: проверьте поля.";
  }
}
