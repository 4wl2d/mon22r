/** Short answers to what the bot asked, before anything else is read in them. */

/** Verbs of paying and receiving, in any form. */
const DONE_VERB = String.raw`(?:оплач|оплат|заплат|уплат|плат|приш|прих|прид|получ|поступ|перев[её]л|перечисл)\p{L}*`;
const END = String.raw`(?![\p{L}\p{N}])`;

/** `да`, `уже оплачено`. What follows may name the amount, the day or the account: `да, 67000 вчера`. */
const DONE = new RegExp(String.raw`^(?:(?:да|ага|угу|уже|готово|сделано|${DONE_VERB})${END}[\s,.!]*)+`, "iu");
/** The same said later in the message: `сегодня оплатил`. */
const DONE_LATER = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:уже\s+)?${DONE_VERB}${END}`, "iu");

/** `не оплачено`, whatever stands around it. */
const DENIED = new RegExp(
  String.raw`(?<![\p{L}\p{N}])не\s+(?:(?:ещ[её]|пока)\s+)?(?:${DONE_VERB}|успел\p{L}*|надо|нужно|буд\p{L}*)`,
  "iu",
);
/** Nothing but words that put it off, at least one of which says so: `ещё нет`, `сегодня попозже`. */
const PUT_OFF = new RegExp(
  String.raw`^(?=.*(?<![\p{L}\p{N}])(?:нет|не|ещ[её]|пока|потом|позже|попозже|завтра|рано)${END})` +
    String.raw`(?:(?:нет|не|ещ[её]|пока|потом|позже|попозже|завтра|рано|сегодня|сейчас|вечером|что|я|мне|буд\p{L}*|${DONE_VERB})${END}[\s,.!]*)+$`,
  "iu",
);

const NO = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:нет|не)${END}`, "iu");

/** `нет, 450`, `нет - 450` and `да, вчера`: the change comes after the first word. `не` alone belongs to what follows. */
const YES_OR_NO = /^(?:(?:да|ага|угу|нет)[\s,.!]+(?:[-–—]\s+)?|не,\s*)(?=\S)/iu;
/** `создать?` answered with yes. */
const CREATE = /^(?:да|ага|угу|давай|создай|создать|новый)[.!]*$/iu;
/** The answer to a question that takes the question back. */
const DROP =
  /^(?:отмена|отмени|отменить|удали|удалить|не надо|не нужно|не записывай|нет|никак(?:ой|ого)|забудь|забей|передумал[аи]?|(?:этого )?не было)[.!]*$/iu;
const REMOVE = /^(?:удали|удалить)[.!]*$/iu;

/** `Уже оплачено?` → `ещё нет`. */
export function isNotYet(message: string): boolean {
  const said = message.trim();
  return DENIED.test(said) || PUT_OFF.test(said);
}

/** The same with a plain `нет` or `не` in it, which takes back an earlier `да`. `завтра` alone does not. */
export function deniesDone(message: string): boolean {
  return isNotYet(message) && NO.test(message);
}

/**
 * What is left of an answer to `Уже оплачено?` without the words that say yes. `leads` when it begins with them,
 * so that nothing else can be meant. Null when it does not say yes.
 */
export function saidDone(message: string): { readonly details: string; readonly leads: boolean } | null {
  const said = message.trim();
  if (DONE.test(said)) return { details: said.replace(DONE, "").trim(), leads: true };
  return DONE_LATER.test(said) ? { details: said.replace(DONE_LATER, "").trim(), leads: false } : null;
}

export function withoutYesOrNo(message: string): string {
  return message.trim().replace(YES_OR_NO, "");
}

export function saysCreate(message: string): boolean {
  return CREATE.test(message.trim());
}

export function dropsQuestion(message: string): boolean {
  return DROP.test(message.trim());
}

export function saysRemove(message: string): boolean {
  return REMOVE.test(message.trim());
}
