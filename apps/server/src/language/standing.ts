import type { BalancePhrase, KnownAccount, LimitPhrase, PlanPhrase, Reading, RegularPhrase } from "../intents.js";
import { type Candidate, chooseAmount, minorOf, scanAmounts } from "./amounts.js";
import { currencyWord, isCounted } from "./currencies.js";
import {
  comingMonth,
  companion,
  dayAt,
  dayNumberAt,
  daysAhead,
  dueAt,
  latestDay,
  lengthOf,
  monthOf,
  partsOf,
  pastDay,
  peelDay,
  type SaidDay,
  stretchAt,
} from "./dates.js";
import { inMonth, type Line, readEntry, remainsOf, type Surroundings, unclear } from "./entries.js";
import { isAccountWord, isPersonDoing, isPersonFrom, isPersonTo } from "./forms.js";
import { isExactThing, isKnownThing, thingsIn } from "./goods.js";
import { kindOf } from "./kinds.js";
import { noteOf, tidy } from "./note.js";
import { readCount } from "./numbers.js";
import { readRefusal } from "./refusals.js";
import {
  type AccountHit,
  accountAt,
  CASH_NAME,
  categoryOf,
  isAnyAccount,
  isBankName,
  isCashWord,
  isPaidWith,
  MINE,
  nameOf,
  type Setting,
  settleAccount,
} from "./setting.js";
import { findPhrase, hasWord, isLatin, joinTokens, type Token, tokenize, without } from "./tokens.js";
import { readTransfer } from "./transfers.js";
import {
  ARRIVING_BILLS,
  FILLERS,
  GIVING_VERBS,
  HOUSEHOLD,
  INCOME_NOUNS,
  INCOME_VERBS,
  isPastVerb,
  isSpendingVerb,
  MONEY,
  PAYERS,
  PREPOSITIONS,
  RECURRING_INCOME,
  RENTED_OUT,
  SENDING_WORDS,
  TO_ME,
  type Words,
  wordSet,
} from "./words.js";

/** Phrases that set something up instead of recording it: expected income, regular payments, limits, balances. */

const MONTH = /^мес(?:яц)?$/;
/** Words that say it is paid every month by themselves. */
const MONTHLY = /^(?:ежемес|помесячно|(?:ежемесячн|регулярн)(?:о|ый|ая|ое|ые)|автоплатеж)$/;
/** These may only describe a payment that has just been made: `оплатил ежемесячный платёж 15000`. */
const DESCRIBES = /^(?:(?:ежемесячн|регулярн)(?:ый|ая|ое|ые)|автоплатеж)$/;
const EXPECTED = wordSet(
  "скоро жду ждем ожидаю ожидаем ожидается ожидаются придет придут поступит поступят получу получим начислят зачислят заработаю заработаем",
);
const WAITING = wordSet("жду ждем ожидаю ожидаем");
/** What others will do for the person, and what they do every month. */
const WILL_GIVE = wordSet(
  "вернет вернут отдаст отдадут даст дадут пришлет пришлют переведет переведут выплатит выплатят скинет скинут кинет кинут",
  "подарит подарят занесет занесут",
);
const GIVES = wordSet(
  "возвращает возвращают отдает отдают дает дают присылает присылают переводит переводят выплачивает выплачивают",
  "скидывает скидывают перечисляет перечисляют",
);
const WILL_PAY = wordSet("заплатит заплатят оплатит оплатят");
const PAYS = wordSet("платит платят оплачивает оплачивают");
const MUST = wordSet("должен должна должны должно обещал обещала обещали");
/** Plans to spend. Nothing has happened yet, and the bot keeps no such list. */
const INTENDED = wordSet(
  "надо нужно планирую планируем планируется планируются собираюсь собираемся хочу хотим хочется хотел хотела хотели собирался собиралась думаю забыть запланируй запланировать",
  "запланировал запланировала запланировали запланирован запланирована запланировано запланированы запланированные планируемые",
);
/** The same said of the spending itself: `запланирована покупка 45000`, `предстоящие платежи:`. */
const FORESEEN = wordSet(
  "запланировал запланировала запланировали запланирован запланирована запланировано запланированы",
  "распланировал распланировала распланировали",
  "запланированный запланированная запланированное запланированные планируемые",
  "предстоит предстоят предстоящий предстоящая предстоящее предстоящие",
);
/** The same in the first person: `куплю телефон 45000`. */
const WILL_DO = wordSet(
  "куплю купим закажу закажем возьму возьмем заплачу заплатим оплачу оплатим доплачу выплачу потрачу потратим отдам отдадим",
  "верну вернем переведу переведем отправлю отправим скину скинем кину сниму снимем внесу внесем положу положим пополню пополним",
  "погашу погасим подарю подарим дам дадим обменяю обменяем поменяю поменяем разменяю",
);
/** The same of going somewhere: `пойдём в кино 1200`, `сходить к врачу 2500`. */
const WILL_GO = wordSet(
  "пойду пойдем пойдет пойдут поеду поедем поедет поедут полечу полетим полетит полетят схожу сходим съезжу съездим слетаю слетаем",
  "зайду зайдем заеду заедем загляну заглянем пойти сходить поехать съездить полететь слетать",
);
/** Said on the way as well, `едем на такси 700`, and a plan when a day is named: `в субботу едем в икею 10000`. */
const GOING = wordSet("иду идем идет идут еду едем едет едут лечу летим летит летят");
/** Promises to give money back, which people add to a loan: `занял у Пети 5000, верну в пятницу`. */
const WILL_RETURN = wordSet("верну вернем отдам отдадим вернет вернут отдаст отдадут");
/** `заплатить интернет 2500` is a thing to do. After `пришлось` it is done. */
const TO_DO = wordSet(
  "купить заказать взять оплатить заплатить доплатить выплатить потратить отдать вернуть дать перевести отправить скинуть",
  "снять положить пополнить погасить подарить получить обменять отложить",
);
const MANAGED = /^(?:пришлось|удалось|успел[аи]?|смог(?:ла|ли)?)$/;
/** Verbs of spending that are not in the past. */
const NOT_PAST = wordSet("трачу плачу покупаю оплачиваю беру стоит купить оплатить заплатить потратить");
/** `напоминай про интернет 2500 15 числа` sets up a payment. */
const REMIND = /^напом(?:ни|ните|инай|инайте|инать|нить|инание|иналка)$/;
const TO_ARRIVE = wordSet("прислать заплатить перевести вернуть отдать прийти выплатить дать поступить");
/** Said about income that keeps coming: `приходит зп`, `5-го будет зарплата`. */
const COMING = wordSet(
  "приходит приходят поступает поступают получаю получаем получает получают получать платят будет",
  "зарабатываю зарабатываем зарабатывает зарабатывают зарабатывать",
);
/** `буду получать 120000 каждый месяц`. */
const WILL_BE = wordSet("буду будем");
const PAYING = wordSet(
  "плачу платим платить оплачиваю оплатить оплачивать заплатить списывают списывается снимают отдаю отдавать уходит уходят",
  "вносить выплачивать",
);

/** `добавь аренду 45000 каждый месяц`: what the bot is to do, not a part of the name. */
const SETS_UP =
  /^(?:добав(?:ь|ьте|ить|ляй)|созда(?:й|йте|ть)|завед(?:и|ите)|завести|постав(?:ь|ьте|ить)|запи(?:ши|шите|сать|сывай)|внес(?:и|ти)|сдела(?:й|йте|ть)|установи(?:ть)?)$/;

type Schedule = { readonly rest: readonly Token[]; readonly said: SaidDay | null };

/** `план зп 180000 5`, `жду зп 180000 5-го`, `каждый месяц аренда 65000 1-го`. */
export function readSchedule(line: Line, setting: Setting): PlanPhrase | RegularPhrase | Reading | null {
  const tokens = planFirst(line.tokens);
  const done = donePart(tokens, setting) ?? doneAfter(tokens, setting);
  if (done !== null) {
    const own = { ...line, tokens: done };
    // `зарплату задержали 120000, обещали в пятницу`: what happened may be that no money came.
    return readRefusal(own) ?? readTransfer(own, setting) ?? readEntry(own, setting);
  }
  // Under `жду:` or `регулярные платежи:` a line with its own `заплатил` is still an entry.
  const around = hasHappened(tokens, setting) ? {} : line.around;
  const planning = endOfPlanning(tokens);
  const commands = planning > 0;
  const planned = commands || around.expected === "planned";
  const reminds = REMIND.test(tokens[0]?.key ?? "");
  if (plansSpending(tokens, around.expected === "planned", setting)) return unclear("spending_plan");
  // `напоминай в 9 вечера` is about the evening reminder.
  if (reminds && saysHour(tokens)) return unclear("not_understood");
  const expected = !reminds && (around.expected === "soon" || isExpected(tokens, setting));
  const monthly = peelMonthly(tokens.slice(reminds ? 1 : planning));
  const repeats = monthly.found || around.monthly === true || reminds || beginsInMonth(tokens, setting);
  if (!planned && isWished(tokens)) return unclear("not_yet");
  // `премию не дадут 30000`, `зарплаты не будет`.
  if (expected && isDenied(tokens)) return unclear("not_understood");
  // `придёт посылка 5000` will cost money, not bring it.
  if (expected && hasWord(tokens, ARRIVING_BILLS)) return unclear("not_understood");
  if (
    isPaydays(tokens) ||
    (saysTwoDays(tokens) && (planned || expected || repeats || hasWord(tokens, RECURRING_INCOME)))
  ) {
    return unclear("two_days");
  }
  if (!planned && !expected && !repeats) {
    // `не надо` and `хочу` alone are answers.
    if (isIntended(tokens) || isGoing(tokens, setting))
      return unclear(tokens.length > 1 && tokens[0]?.key !== "не" ? "not_yet" : "not_understood");
    // `Петя должен 700`: the bot keeps no debts.
    if (hasWord(tokens, MUST)) return unclear("owed");
    // Only months repeat here. One entry now would be a wrong reading of `каждую неделю`.
    return repeatsOtherwise(tokens) ? unclear("other_rhythm") : null;
  }
  if (!planned && !expected && monthly.found && hasHappened(tokens, setting)) {
    if (!peelMonthly(tokens.filter((token) => !DESCRIBES.test(token.key))).found) return null;
    // `потратил 30000 в месяц на еду` sums a month up.
    if (tokens.some((token) => /^(?:по|ис|рас)трати/.test(token.key))) return unclear("not_understood");
  }
  const schedule = peelScheduledDay(monthly.rest, setting, commands ? PLANNED_IN : IN);
  if (schedule === "no_such_day") return unclear("no_such_day");
  if (reminds && !monthly.found && isOneDay(schedule.said)) return unclear("one_reminder");
  const income = planned || expected || kindOf(schedule.rest).type === "income" || bringsIncome(schedule.rest);
  const choice = chooseAmount(schedule.rest, scanAmounts(schedule.rest, setting.held));
  const isLed = around.expected !== undefined || repeats;
  if (choice.type === "none") {
    // `каждый месяц` alone names nothing, and `жду деньги` does.
    const isNamed = hasWord(schedule.rest, MONEY) || nameOfSchedule(schedule.rest, income, isLed) !== "";
    return unclear(isNamed ? "no_amount" : "not_understood");
  }
  if (choice.type === "unclear") return unclear(choice.reason);
  if (namesBudget(tokens, setting) !== null) return unclear("spending_plan");
  const said = dueIn(schedule.said ?? around.due ?? null, planned || expected ? around.month : undefined, setting);
  // `напоминай платить` goes on every month, `напомни заплатить` may be meant once.
  if (reminds && said === null && !monthly.found && !/^напомина/.test(tokens[0]?.key ?? "")) {
    return unclear("one_reminder");
  }
  // `план зп 5` says the day and lacks the amount.
  const { start: at, end: after } = choice.candidate;
  const isShort = after === at + 1 && DAY_NUMBER.test(schedule.rest[at]?.key ?? "");
  const namesDay = planned || hasWord(schedule.rest, RECURRING_INCOME) || schedule.rest[at - 1]?.key === "до";
  if (namesDay && said === null && isShort) return unclear("no_amount");
  const paid = accountIn(schedule.rest, choice.candidate, income, setting);
  const amountMinor = minorOf(paid.amount.value, paid.amount.currency, paid.account?.currency ?? setting.bareCurrency);
  if (amountMinor === null || amountMinor <= 0) return unclear("bad_amount");
  const today = partsOf(setting.today);
  const start = said === null ? today : comingMonth(said, setting.today);
  if (start === null) return unclear("no_such_day");
  const name = nameOfSchedule(paid.words, income, isLed) || (income ? "доход" : "платёж");
  const shared = {
    name,
    amountMinor,
    currency: paid.amount.currency,
    dayOfMonth: start.day,
    month: { year: start.year, month: start.month },
    ...(paid.account === null ? {} : { accountId: paid.account.id }),
  };
  if (income) {
    const recurring = planned || tokenize(name).some((token) => RECURRING_INCOME.has(token.key));
    return { type: "plan", ...shared, ...(!repeats && (isOneDay(said) || !recurring) ? { once: true } : {}) };
  }
  const category = line.tag === null ? categoryOf(tokenize(name), setting) : null;
  const categoryId = category?.id ?? (line.tag === null ? line.around.categoryId : undefined);
  return { type: "regular", ...shared, categoryName: line.tag, ...(categoryId === undefined ? {} : { categoryId }) };
}

/** `зарплата 180000 5 числа` under `планы на декабрь:` is due in December, and without a day about this one. */
function dueIn(said: SaidDay | null, month: Surroundings["month"], setting: Setting): SaidDay | null {
  if (month === undefined) return said;
  const day = Math.min(partsOf(setting.today).day, lengthOf(month));
  const due = inMonth(said ?? { type: "calendar", day }, month);
  return comingMonth(due, setting.today) === null ? said : due;
}

/** `завтра`, `в пятницу`, `5 декабря`, but not `5 числа`, which every month has. */
function isOneDay(said: SaidDay | null): boolean {
  return said !== null && (said.type !== "calendar" || said.month !== undefined);
}

/** `кафе 10000 план` in the order of `план кафе 10000`. */
function planFirst(tokens: readonly Token[]): readonly Token[] {
  const [last, previous] = [tokens.at(-1), tokens.at(-2)];
  return last?.key === "план" && previous?.kind === "number" ? [last, ...tokens.slice(0, -1)] : tokens;
}

const PLAN = /^(?:план(?:ы|ах|е)?|прогнозы?)$/;

/**
 * Where `план`, `мой план`, `в планах` at the beginning ends. 0 for a line that plans nothing: in `план питания 3000`
 * the next word belongs to the plan, and the plan was bought.
 */
function endOfPlanning(tokens: readonly Token[]): number {
  // `в планах купить`, while nobody knows what `в план 500` is.
  const isIn = tokens[0]?.key === "в" && /^план(?:ах|е)$/.test(tokens[1]?.key ?? "");
  const start = isIn || /^(?:мо[йи]|наши?)$/.test(tokens[0]?.key ?? "") ? 1 : 0;
  const [plan, next, about] = tokens.slice(start);
  if (!PLAN.test(plan?.key ?? "")) return 0;
  // `прогноз на декабрь`, while `прогноз на футбол` is a bet.
  const isTimed = PLANNED_TIME.test(about?.key ?? "") || monthOf(about?.key) !== null;
  if (/^прогноз/.test(plan?.key ?? "") && !(next?.key === "на" && isTimed)) return 0;
  // `планы по доходам: зарплата 180000 5 числа`.
  if (next?.key === "по" && NAMES_ARRIVALS.test(about?.key ?? "")) return start + 3;
  const isGenitive = /[а-я]{2}(?:ния|[оеь]к|ий|[ое]в|ей)$/.test(next?.key ?? "");
  const isPlan = !isGenitive || next?.key === "доходов" || INCOME_NOUNS.has(next?.key ?? "") || isPersonDoing(next);
  return isPlan ? start + 1 : 0;
}

const SPENDING =
  /^(?:трат(?:[аы]|ам)?|расход(?:ы|ов|а|ам)?|затрат(?:[аы]|ам)?|покупок|покупки|покупкам|платежей|платежам)$/;
const ALLOTS = /^(?:выдел(?:ил[аи]?|яю|яем|им|ить|ено|ены)|залож(?:ил[аи]?|им|ить|ено|ены))$/;
/** `план на месяц 100000`: whether the money is to come or to go is not said. */
const PLANNED_TIME = /^(?:на|в|недел[юи]|месяц|квартал|полгода|год)$/;
/** `план накопить 100000`. */
const SAVES_UP = /^(?:накопить|отложить|скопить|сэкономить)$/;

/**
 * `план расходов на ноябрь 100000`, `план на кафе 10000`, `выделил на кафе 10000`, and `продукты 30000` in a list of
 * plans: money to be spent, which is a limit or a payment, while `план зп 180000` is expected and `план аренда 40000`
 * may be the rent of a flat that is let.
 */
function plansSpending(tokens: readonly Token[], isListed: boolean, setting: Setting): boolean {
  if (tokens.some(isPersonTo) || namesIncome(tokens) || hasWord(tokens, TO_ME)) return false;
  if (tokens.some((token) => ALLOTS.test(token.key))) return findPhrase(tokens, ["на"]) !== -1;
  const isPlan = tokens.slice(0, 2).some(({ key }) => /^планы?$/.test(key));
  if (isPlan && tokens.some((token) => SPENDING.test(token.key))) return true;
  const start = endOfPlanning(tokens);
  if (start === 0) return isListed;
  const words = tokens.slice(start).filter((token) => token.kind === "word" && currencyWord(token) === null);
  const isTimed = words.every(({ key }) => PLANNED_TIME.test(key) || monthOf(key) !== null);
  if ((words.length > 0 && isTimed) || words.some(({ key }) => SAVES_UP.test(key))) return true;
  const isMeant = words.some(({ key }, index) => {
    const next = words[index + 1];
    const names = next !== undefined && monthOf(next.key) === null && accountAt(words, index + 1, setting) === null;
    return key === "на" && names && !/^(?:месяц|год|недел)/.test(next.key);
  });
  const isBought = thingsIn(words.map((token) => token.key)).length > 0 || categoryOf(words, setting) !== null;
  return isMeant || (isBought && !hasWord(tokens, RECURRING_INCOME));
}

function namesIncome(tokens: readonly Token[]): boolean {
  return hasWord(tokens, INCOME_NOUNS) || tokens.some(isPersonDoing) || kindOf(tokens).type === "income";
}

/** `в 9 вечера`, `в 21:00`, `вечером`. */
function saysHour(tokens: readonly Token[]): boolean {
  return tokens.some((token, index) => {
    if (/^(?:утром|днем|вечером|ночью|утра|вечера|ночи|час(?:ов|а)?|\d{1,2}:\d{2})$/.test(token.key)) return true;
    const isAt = token.key === "в" && /^\d{1,2}$/.test(tokens[index + 1]?.key ?? "");
    return isAt && !/^(?:числ|день)/.test(tokens[index + 2]?.key ?? "");
  });
}

/**
 * What has happened, without what is to be done later: `занял у Пети 5000, верну в пятницу` is a loan, and `купил хлеб
 * 90, надо ещё молоко` is bread. Null when nothing is said about later, or nothing has happened yet.
 */
function donePart(tokens: readonly Token[], setting: Setting): readonly Token[] | null {
  const isLater = (token: Token) =>
    [WILL_DO, WILL_GIVE, WILL_PAY, INTENDED, TO_DO, MUST, EXPECTED].some((words) => words.has(token.key));
  const going = goesLater(tokens, setting) ? placeOfGoing(tokens) : -1;
  const verb = tokens.findIndex((token, index) => isLater(token) || index === going);
  if (verb < 1) return null;
  const mark = tokens.flatMap(({ key }, index) => (index < verb && /^[,.;(!-]$/.test(key) ? [index] : [])).at(-1) ?? 0;
  const isPriced = (part: readonly Token[]) => scanAmounts(part, setting.held).length > 0;
  let end = mark;
  if (!isPriced(tokens.slice(0, mark))) {
    if (!WILL_RETURN.has(tokens[verb]?.key ?? "") && verb !== going) return null;
    end = verb;
    // `занял 5000 у Пети в пятницу верну`, `дал Пете 5000 он вернёт`.
    const day = tokens.findIndex((_, index) => index < verb && dayAt(tokens, index, setting.today)?.end === verb);
    if (day !== -1) end = day;
    while (end > 0 && /^(?:в|во|и|а|но|я|он|она|они|мы|потом)$/.test(tokens[end - 1]?.key ?? "")) end -= 1;
  }
  // The companion of a heading is no amount of its own.
  const [done, later] = [tokens.slice(0, end), tokens.slice(end).filter((token) => token !== companion)];
  // `обед 900, Петя вернёт половину`: the lunch was paid for, while `долг 900, Петя вернёт` is what he owes. So it was
  // in `кофе 350, в субботу пойдём в кино`, while in `кино 1200, пойдём в субботу` nothing was.
  const isElsewhere =
    goesLater(later, setting) &&
    peelDay(later, setting.today).rest.some(({ key }) => PREPOSITIONS.has(key) || key === "домой");
  const isBought = (later.some(isPersonDoing) || isElsewhere) && thingsIn(done.map(({ key }) => key)).length > 0;
  // `зп 100000, аванс придёт 20-го`: the advance is another sum.
  const isOther = hasWord(done, INCOME_NOUNS) && hasWord(later, INCOME_NOUNS);
  const isActed = isBought || isOther || done.some(({ key }) => isPastVerb(key) || movesMoney(key));
  return isActed && isPriced(done) && !isPriced(peelDay(later, setting.today).rest) ? done : null;
}

/**
 * The purchase in `скоро отпуск, купил билеты 30000` and `завтра зп, обед 900`: the first clause only tells what is
 * ahead. Null when the amount is a part of it, as in `скоро аванс, 50000`.
 */
function doneAfter(tokens: readonly Token[], setting: Setting): readonly Token[] | null {
  const comma = tokens.findIndex((token) => token.key === ",");
  const start = comma === -1 ? tokens.findIndex(({ key }) => movesMoney(key)) : comma + 1;
  const [ahead, done] = [tokens.slice(0, Math.max(start, 0)), tokens.slice(start)];
  const isScene =
    hasWord(ahead, SOON) || goesLater(ahead, setting) || (hasWord(ahead, INCOME_NOUNS) && isAhead(ahead, setting));
  if (!isScene || hasWord(done, INCOME_NOUNS)) return null;
  if (peelDay(ahead, setting.today).rest.some((token) => token.kind === "number")) return null;
  const isActed = done.some(({ key }) => movesMoney(key));
  return isActed || thingsIn(done.map(({ key }) => key)).length > 0 ? done : null;
}
const SOON = new Set(["скоро"]);
/** `пойдём в кино`, `пойду домой`. */
const leadsAway = ({ key }: Token) => /^(?:во?|на|ко?|из|за|до|домой)$/.test(key);

/** What the words before or after a list make of all its parts. */
export type Arrangement = Pick<Surroundings, "monthly" | "expected" | "due" | "refused">;

const NAMES_PAYMENTS =
  /^(?:платеж[иа]?|расходы?|трат[ыа]|доход(?:ы|ов|ам)?|поступлени(?:[яей]|ям)|списани[яе]|подписки|мо[ий]|наши?|все)$/;
const NAMES_ARRIVALS = /^(?:доход(?:ы|ов|ам)?|поступлени(?:[яей]|ям))$/;
/** They say who and when, and nothing about what the list is. */
const isAside = ({ key }: Token) => FILLERS.has(key) || TO_ME.has(key);

/**
 * `регулярные платежи:`, `каждый месяц:`, `жду:`, `план:`, `надо купить:` above a list. Null for any other title. What
 * a title with `каждый месяц` says besides may change its meaning, so such a list is refused rather than written.
 * `isAhead` tells of a coming month in it: `расходы на декабрь:`.
 */
export function arrangementOf(tokens: readonly Token[], titled = false, isAhead = false): Arrangement | null {
  const monthly = peelMonthly(tokens);
  const words = monthly.rest.filter((token) => token.kind === "word" && !isAside(token));
  const own = words.filter((token) => !NAMES_PAYMENTS.test(token.key));
  const isEach = (isIt: (token: Token) => boolean) => own.length > 0 && own.every(isIt);
  const isIn =
    (...sets: readonly Words[]) =>
    ({ key }: Token) =>
      sets.some((set) => set.has(key));
  if (isAhead && words.length > 0 && own.length === 0) {
    return words.every(({ key }) => NAMES_ARRIVALS.test(key)) ? { expected: "planned" } : { refused: "spending_plan" };
  }
  if (monthly.found) {
    // `каждый месяц получаю:`, `каждый месяц нужно платить:`.
    const comes = hasWord(words, COMING) || words.some(({ key }) => NAMES_ARRIVALS.test(key));
    if (own.every(isIn(PAYING, COMING, INTENDED))) return { monthly: true, ...(comes ? { expected: "soon" } : {}) };
    if (titled) return { refused: "not_understood" };
  }
  if (isEach(({ key }) => /^(?:обязательн|постоянн|фиксированн)ые$/.test(key)) && own.length < words.length) {
    return { monthly: true };
  }
  // `планы:`, `в планах:`, `планы по доходам:`, `прогноз на декабрь:`.
  if (isEach(({ key }) => PLAN.test(key) || /^(?:на|в|по)$/.test(key)) && own.some(({ key }) => PLAN.test(key))) {
    return { expected: "planned" };
  }
  if (PLAN.test(words[0]?.key ?? "") && words.slice(1).every(isSpendingOfPlan)) return { refused: "spending_plan" };
  if (isEach(isWaited) && own.some(({ key }) => key !== "скоро")) return { expected: "soon" };
  const must = own.find((token) => MUST.has(token.key))?.key ?? "";
  if (must !== "" && isEach(isIn(MUST, TO_ARRIVE))) {
    // `должны прийти:`, while `мне должны:` lists debts, and `мы должны вернуть:` is about the person.
    const isArrival = own.length > 1 && /^(?:должны|должно|обещали)$/.test(must) && !hasWord(tokens, new Set(["мы"]));
    return isArrival ? { expected: "soon" } : { refused: "not_understood" };
  }
  // `не забыть заплатить:`, `скоро:`.
  const isToCome = (token: Token) =>
    isIn(INTENDED, FORESEEN, WILL_DO, TO_DO)(token) || /^(?:не|скоро|будущие)$/.test(token.key);
  return isEach(isToCome) && own.some(({ key }) => key !== "не") ? { refused: "not_yet" } : null;
}

const isSpendingOfPlan = ({ key }: Token) => SPENDING.test(key) || /^(?:на|по)$/.test(key);

/** `жду`, `ожидаемые`, `скоро придут`, `вернут`. */
function isWaited({ key }: Token): boolean {
  return EXPECTED.has(key) || WILL_GIVE.has(key) || /^ожидаемы[ейх]$/.test(key);
}

/** `каждый месяц аренда 65000 1-го, …` and `мне каждый месяц приходит зп 180000 5-го, …`: it covers the whole list. */
export function beginsMonthly(tokens: readonly Token[]): boolean {
  if (peelMonthly(tokens).rest[0]?.index !== tokens[0]?.index) return true;
  const place = tokens.findIndex((_, index) => monthlyAt(tokens, index) !== null);
  // `у меня каждый месяц аренда 65000 1-го, интернет 2500 5-го`.
  const isLeading = (token: Token) =>
    isAside(token) ||
    /^(?:у|меня|нас)$/.test(token.key) ||
    [PAYING, COMING, INTENDED].some((set) => set.has(token.key));
  return place > 0 && tokens.slice(0, place).every(isLeading);
}

/** `каждое 1-е число аренда 65000, 5-го интернет 2500`: a part with a day of its own is paid every month as well. */
export function alsoMonthly(head: readonly Token[], part: readonly Token[], { today }: Setting): boolean {
  const { said } = peelDay(part, today);
  return peelEach(head)?.[0]?.index === head[0]?.index && said?.type === "calendar" && said.month === undefined;
}

/**
 * What the first part of a list makes of another one: after `жду аванс 60000` a salary is expected too, and after
 * `Саша должен вернуть 5000` so is `Петя 3000`. A coffee among them was still bought.
 */
export function alsoExpected(
  head: readonly Token[],
  part: readonly Token[],
  setting: Setting,
): Surroundings["expected"] {
  const plans = endOfPlanning(head) > 0;
  // `план на декабрь продукты 30000 кафе 10000`.
  if (plans && plansSpending(head, false, setting)) return "planned";
  if (plans || WAITING.has(head[0]?.key ?? "")) {
    const bought = !hasWord(part, INCOME_NOUNS) && thingsIn(part.map((token) => token.key)).length > 0;
    return bought ? undefined : plans ? "planned" : "soon";
  }
  const [person] = part[0]?.key === "от" ? part.slice(1) : part;
  const isOnlyPerson = part
    .filter((token) => token.kind === "word")
    .every((token) => token === person || token.key === "от");
  const isPerson = part[0]?.key === "от" ? isPersonFrom(person) : isPersonDoing(person);
  // `каждый месяц мама присылает 5000, папа 3000`.
  const comes = isExpected(head, setting) || (peelMonthly(head).found && bringsIncome(head));
  return isPerson && isOnlyPerson && comes ? "soon" : undefined;
}

/** `интернет 2500, телефон 1200 каждый месяц 1 числа`: what is said after the last amount covers the list. */
export function closingRhythm(tokens: readonly Token[], today: string): Arrangement | null {
  const place = tokens.findIndex((token, index) => {
    // `3000 в месяц` and `999/мес` go with their own price.
    return monthlyAt(tokens, index) !== null && !/^(?:в|\/)$/.test(token.key);
  });
  const end = monthlyAt(tokens, place);
  if (end === null || !tokens.slice(0, place).some((token) => token.kind === "number")) return null;
  const rest = tokens.slice(end).filter((token) => token.kind !== "mark");
  if (rest.length === 0) return { monthly: true };
  const due = dueAt(rest, 0, today) ?? dayAt(rest, 0, today);
  return due?.end === rest.length ? { monthly: true, due: due.said } : null;
}

/** `каждый месяц 10 и 25`, `10-го и 25-го`, `5 и 20 числа по 90000`, `5, 20 100000`, `5/20`: a plan has one day. */
function saysTwoDays(said: readonly Token[]): boolean {
  const tokens = said.flatMap((token) => {
    const [, ...parts] = /^(\d{1,2})([/,-])(\d{1,2})$/.exec(token.key) ?? [];
    return parts.length === 0 ? [token] : parts.map((key) => ({ ...token, key }));
  });
  return tokens.some((_, index) => {
    const last = dayNumberAt(tokens, index);
    if (last === null) return false;
    const joint = tokens[index - 1]?.key ?? "";
    const end = /^[и,/-]$/.test(joint) ? index - 1 : index;
    const first = [end - 1, end - 2, end - 3].find((at) => dayNumberAt(tokens, at)?.end === end);
    if (first === undefined) return false;
    const next = tokens[last.end];
    // `5 20 100000`, while `15 20 000` is a day and a price.
    const isInThousands = next?.kind === "number" && /^(?:k|т|тыс.*)$/.test(tokens[last.end + 1]?.key ?? "");
    // `5-10 числа` is one day or another.
    if (joint === "-" && /^числ/.test(next?.key ?? "")) return false;
    if (joint !== "и") return isInThousands || /^(?:\d{4,}|числ.*|по)$/.test(next?.key ?? "");
    if (next === undefined || next.kind === "mark" || /^(?:числ.*|по|кажд.*)$/.test(next.key)) return true;
    // `каждый месяц 5 и 20 зп 100000`, while `каждый месяц 5 и 20 евро` are two amounts.
    if (tokens[first - 1]?.key === "месяц") return currencyWord(next) === null;
    return next.kind === "number" && dayNumberAt(tokens, last.end) === null;
  });
}

/** Whether ` и ` in the line stands between two days of one arrangement, not between two entries. */
export function namesTwoDays(tokens: readonly Token[]): boolean {
  return isPaydays(tokens) || (saysTwoDays(tokens) && (peelMonthly(tokens).found || hasWord(tokens, RECURRING_INCOME)));
}

/** `аванс 20 числа, зарплата 5`: when both are paid, and no sum. */
function isPaydays(tokens: readonly Token[]): boolean {
  const days = tokens.flatMap(({ kind }, index) => (kind === "number" ? [dayNumberAt(tokens, index)] : []));
  const paid = tokens.filter(({ key }) => RECURRING_INCOME.has(key) && !key.startsWith("аренд"));
  const isDay = (found: (typeof days)[number]) => found !== null && currencyWord(tokens[found.end]) === null;
  return paid.length > 1 && days.length > 1 && days.every(isDay);
}

/** `каждый понедельник`, `каждые 2 недели`, `по пятницам`, `раз в неделю`, `ежегодно`. */
function repeatsOtherwise(tokens: readonly Token[]): boolean {
  return tokens.some((token, index) => {
    const next = tokens[index + 1]?.key ?? "";
    if (/^кажд(?:ую|ый|ое|ые)$/.test(token.key)) {
      const start = readCount(tokens, index + 1)?.end ?? index + 1;
      // `каждый второй месяц`.
      return tokens
        .slice(start, start + 2)
        .some(({ key }) =>
          /^(?:недел|д(?:ень|ня|ней)$|числ[оа]$|год|лет$|месяц|полгода|утро|вечер|выходны|понедельник|вторник|сред[ыу]$|четверг|пятниц|суббот|воскресень)/.test(
            key,
          ),
        );
    }
    if (token.key === "по")
      return /^(?:понедельник|вторник|сред|четверг|пятниц|суббот|воскресень|выходн|будн)[а-я]*[мя]$/.test(next);
    if (token.key === "раз" && next === "в")
      return /^(?:недел|год|день|квартал|полгода)/.test(tokens[index + 2]?.key ?? "");
    return /^(?:еженедельн|ежегодн|ежедневн|ежеквартальн)(?:о|ый|ая|ое|ые)$/.test(token.key);
  });
}

function isDenied(tokens: readonly Token[]): boolean {
  return tokens.some(({ key }, index) => {
    const isAwaited = [EXPECTED, COMING, WILL_GIVE, WILL_PAY].some((words) => words.has(key));
    return isAwaited && tokens[index - 1]?.key === "не";
  });
}

function isExpected(tokens: readonly Token[], setting: Setting): boolean {
  // `скоро куплю телефон 45000` will be spent.
  if (hasWord(tokens, SOON) && (hasWord(tokens, WILL_DO) || goesLater(tokens, setting))) return false;
  if (hasWord(tokens, EXPECTED) || comesToMe(tokens, WILL_GIVE, WILL_PAY)) return true;
  // `завтра зп 180000`, `через неделю аванс 50000`.
  const income = hasWord(tokens, INCOME_NOUNS) && !tokens.some(isPersonTo);
  if (income && isAhead(tokens, setting)) return true;
  if ((hasWord(tokens, COMING) || hasWord(tokens, INTENDED)) && hasWord(tokens, INCOME_NOUNS)) return true;
  if (!hasWord(tokens, TO_ARRIVE) || !hasWord(tokens, MUST)) return false;
  // `должна прийти зарплата 120000 5-го`.
  if (income && tokens.some(({ key }) => /^(?:прийти|поступить)$/.test(key))) return true;
  // `должны прислать` is about others, `я должен заплатить` and `обещал вернуть Пете` are about the person.
  if (hasWord(tokens, TO_ME)) return true;
  const others = tokens.some((token) => /^(?:должны|обещали)$/.test(token.key)) && !hasWord(tokens, new Set(["мы"]));
  return (others || tokens.some(isPersonDoing)) && !tokens.some(isPersonTo);
}

/**
 * Whether the money these verbs speak of comes to the person: `клиент заплатит 50000`, `мама присылает 5000`, but not
 * `муж заплатит за интернет`, `Петя оплатит обед` or `мама даст Саше 5000`.
 */
function comesToMe(tokens: readonly Token[], gives: Words, pays: Words): boolean {
  const verb = tokens.find((token) => gives.has(token.key) || pays.has(token.key));
  if (verb === undefined) return false;
  if (hasWord(tokens, TO_ME)) return true;
  if (tokens.some(isPersonTo)) return false;
  if (tokens.some((token) => PAYERS.test(token.key))) return true;
  const isPrice = tokens.some((token) => token.key === "за");
  const isFamily = hasWord(tokens, HOUSEHOLD);
  return gives.has(verb.key) ? !(isPrice && isFamily) : !verb.key.startsWith("оплат") && !isPrice && !isFamily;
}

/** Income that keeps coming: `приходит зп`, `мама присылает 5000`, `за сдачу квартиры 40000`. */
function bringsIncome(tokens: readonly Token[]): boolean {
  const rented = tokens.some((token) => /^сда(?:ч[аиуе]|ю|ем)$/.test(token.key)) && hasWord(tokens, RENTED_OUT);
  return rented || hasWord(tokens, COMING) || comesToMe(tokens, GIVES, PAYS);
}

/** `куплю телефон`, `надо заплатить`, `оплатить аренду`, `муж заплатит за интернет`: nothing has been paid yet. */
function isIntended(tokens: readonly Token[]): boolean {
  if ([INTENDED, WILL_DO, WILL_GIVE, WILL_PAY].some((words) => hasWord(tokens, words))) return true;
  // `купил билеты на предстоящий отпуск` was paid.
  if (tokens.some((token) => movesMoney(token.key) || MANAGED.test(token.key))) return false;
  return hasWord(tokens, TO_DO) || hasWord(tokens, FORESEEN) || setsAside(tokens) || isToBePaid(tokens);
}

/**
 * `в субботу пойдём в кино 1200`, `кино 1200, пойдём в субботу`, while in `кофе 350, пойду домой` and `поедем на дачу,
 * мясо 2000` something else was paid for.
 */
function isGoing(tokens: readonly Token[], setting: Setting): boolean {
  if (!goesLater(tokens, setting)) return false;
  if (tokens.some((token) => movesMoney(token.key) || MANAGED.test(token.key))) return false;
  const { said, rest } = peelDay(tokens, setting.today);
  const after = rest.slice(placeOfGoing(rest) + 1);
  const [number, mark] = [
    after.findIndex(({ kind }) => kind === "number"),
    after.findIndex(({ kind }) => kind === "mark"),
  ];
  if (number === -1) return after.length === 0 && said?.type === "weekday";
  return mark === -1 || number <= mark + 1;
}

/** Where the verb of going stands. `на еду 3000`, `еду для кота` and `лечу зуб` are no way anywhere. */
function placeOfGoing(tokens: readonly Token[]): number {
  return tokens.findIndex(({ key }, index) => {
    if (WILL_GO.has(key)) return true;
    const [before, next] = [tokens[index - 1], tokens[index + 1]];
    if (!GOING.has(key) || PREPOSITIONS.has(before?.key ?? "")) return false;
    return next === undefined || next.kind === "mark" || leadsAway(next);
  });
}

/** `пойду к врачу`, `в субботу едем на дачу`, `скоро едем в отпуск`. */
function goesLater(tokens: readonly Token[], setting: Setting): boolean {
  const { said, rest } = peelDay(tokens, setting.today);
  const verb = rest[placeOfGoing(rest)];
  return verb !== undefined && (WILL_GO.has(verb.key) || said?.type === "weekday" || hasWord(tokens, SOON));
}

/** `к оплате аренда 65000`, `счёт к оплате: интернет 2500`, while `к оплате 200` ends a receipt. */
function isToBePaid(tokens: readonly Token[]): boolean {
  const place = tokens.findIndex(
    ({ key }, index) => key === "к" && /^(?:оплате|уплате)$/.test(tokens[index + 1]?.key ?? ""),
  );
  const isLeading = place === 0 || (place === 1 && /^счета?$/.test(tokens[0]?.key ?? ""));
  return isLeading && thingsIn(tokens.slice(place + 2).map(({ key }) => key)).length > 0;
}

/** `хочу зарабатывать 200000 в месяц`. */
function isWished(tokens: readonly Token[]): boolean {
  const verb = tokens.findIndex(({ key }) => /^(?:получать|зарабатывать)$/.test(key));
  return tokens.slice(0, Math.max(verb, 0)).some(({ key }) => /^хо(?:чу|тим|чется|тел[аи]?)$/.test(key));
}

/** `выделил на кафе 10000`, but not `мама выделила мне 5000`. */
function setsAside(tokens: readonly Token[]): boolean {
  const verb = tokens.findIndex(({ key }) => /^(?:выдел|залож)ил[аи]?$/.test(key));
  const isGiven = hasWord(tokens, TO_ME) || tokens.some((token) => isPersonDoing(token) || isPersonTo(token));
  return verb !== -1 && !isGiven && tokens.slice(verb).some(({ key }) => key === "на");
}

/** Unlike `isPastVerb` in words.ts, it knows only the verbs by which money moves. */
function movesMoney(key: string): boolean {
  return (isSpendingVerb(key) && !NOT_PAST.has(key)) || INCOME_VERBS.has(key) || GIVING_VERBS.has(key);
}

/** `списали`, `сработал`, `вчера`. */
function hasHappened(tokens: readonly Token[], setting: Setting): boolean {
  if (
    tokens.some((token) => movesMoney(token.key) || /^(?:сработал|прошел|прошла|списался|списалась)$/.test(token.key))
  )
    return true;
  const { said } = peelDay(tokens, setting.today);
  return said?.type === "exact" && said.day <= setting.today;
}

function isAhead(tokens: readonly Token[], setting: Setting): boolean {
  const { said } = peelDay(tokens, setting.today);
  const day = said ?? monthSaid(tokens, setting)?.said ?? null;
  if (day === null) return false;
  // Pay is named after the nearest such day, `зп 25 декабря`, while a purchase is always behind.
  if (daysAhead(day, setting.today) < 180) return true;
  const settled = pastDay(day, setting.today);
  return "problem" in settled && settled.problem === "future_date";
}

/** Where the word for `every month` that begins at `start` ends. */
function monthlyAt(tokens: readonly Token[], start: number): number | null {
  const [key = "", next = "", third = ""] = [0, 1, 2].map((offset) => tokens[start + offset]?.key);
  if (MONTHLY.test(key)) return start + 1;
  if (key === "раз" && next === "в" && MONTH.test(third)) return start + 3;
  if (/^кажд(?:ый)?$/.test(key) && MONTH.test(next)) return start + 2;
  // `в конце каждого месяца` and `каждое последнее число месяца` name a day too.
  const [part = "", last = ""] = [1, 2].map((offset) => tokens[start - offset]?.key);
  const isOfDay = /^(?:начал|середин|конц)/.test(part) || /^последн/.test(last);
  if (key === "каждого" && next === "месяца") return isOfDay ? start + 1 : start + 2;
  const isEach = /^кажд(?:ый|ое|ого)$/.test(key);
  if (isEach && /^последн/.test(next) && /^(?:день|дня|числ[оа])$/.test(third)) return start + 1;
  return /^(?:в|\/)$/.test(key) && MONTH.test(next) ? start + 2 : null;
}

export function peelMonthly(tokens: readonly Token[]): { readonly rest: readonly Token[]; readonly found: boolean } {
  let rest = tokens;
  for (let index = 0; index < rest.length; ) {
    const end = monthlyAt(rest, index);
    if (end === null) index += 1;
    else rest = without(rest, index, rest[end]?.key === "." ? end + 1 : end);
  }
  const each = peelEach(rest);
  return { rest: each ?? rest, found: each !== null || rest.length < tokens.length };
}

/** `каждое 5-е число`, `каждого 5`, `по 5-м числам` become `5 числа`, so nothing takes the day for an amount. */
function peelEach(tokens: readonly Token[]): readonly Token[] | null {
  for (const [index, token] of tokens.entries()) {
    const day = /^(?:кажд(?:ое|ого)|по)$/.test(token.key) ? dayNumberAt(tokens, index + 1) : null;
    if (day === null) continue;
    const named = /^числ/.test(tokens[day.end]?.key ?? "") ? 1 : 0;
    if (token.key === "по" && tokens[day.end]?.key !== "числам") continue;
    const said = tokenize(`${day.day} числа`).map((part) => ({ ...part, index: token.index + part.index }));
    return [...tokens.slice(0, index), ...said, ...tokens.slice(day.end + named)];
  }
  return null;
}

/** The day of the month, wherever it stands; without a word for it, the short number at the very end. */
function peelScheduledDay(tokens: readonly Token[], setting: Setting, leads: RegExp): Schedule | "no_such_day" {
  const from = monthSaid(tokens, setting, leads);
  const found = findScheduledDay(from?.rest ?? tokens, setting);
  if (from === null || found === "no_such_day") return found;
  if (found.said === null) return { rest: found.rest, said: from.said };
  // `аренда 45000 5 числа с декабря`. This month goes without saying.
  const { said } = found;
  const { month, year } = from.said;
  const now = partsOf(setting.today);
  if (
    said.type !== "calendar" ||
    said.month !== undefined ||
    (month === now.month && (year ?? now.year) === now.year)
  ) {
    return found;
  }
  return { rest: found.rest, said: { ...from.said, day: said.day } };
}

/** `аренда 45000 5 числа с декабря`: from that month on. */
function beginsInMonth(tokens: readonly Token[], setting: Setting): boolean {
  const from = monthSaid(tokens, setting);
  const day = from?.begins === true ? findScheduledDay(from.rest, setting) : "no_such_day";
  return day !== "no_such_day" && day.said !== null && !isOneDay(day.said);
}

type InMonth = {
  readonly rest: readonly Token[];
  readonly said: SaidDay & { readonly type: "calendar"; readonly month: number };
  readonly begins: boolean;
};

const IN = /^(?:во?|со?)$/;
/** `план на декабрь зп 180000`. */
const PLANNED_IN = /^(?:на|во?|со?)$/;

/** `премия в декабре` keeps today's day of the month, `с декабря` begins on the first. */
function monthSaid(tokens: readonly Token[], { today }: Pick<Setting, "today">, leads = IN): InMonth | null {
  const place = tokens.findIndex((token, index) => {
    return monthOf(token.key) !== null && leads.test(tokens[index - 1]?.key ?? "");
  });
  const month = monthOf(tokens[place]?.key);
  if (month === null) return null;
  const { year, day } = partsOf(today);
  const begins = /^со?$/.test(tokens[place - 1]?.key ?? "");
  const start = /^начина/.test(tokens[place - 2]?.key ?? "") ? place - 2 : place - 1;
  const next = tokens[place + 1]?.key ?? "";
  const written = /^20\d{2}$/.test(next) ? { year: Number(next) } : {};
  const said = {
    type: "calendar",
    day: begins ? 1 : Math.min(day, lengthOf({ year, month })),
    month,
    ...written,
  } as const;
  return { rest: without(tokens, start, place + (written.year === undefined ? 1 : 2)), said, begins };
}

function findScheduledDay(tokens: readonly Token[], setting: Setting): Schedule | "no_such_day" {
  for (let index = 0; index < tokens.length; index += 1) {
    const found =
      dueAt(tokens, index, setting.today) ??
      dayAt(tokens, index, setting.today) ??
      stretchAt(tokens, index, setting.today);
    if (found === null || (found.said.type === "exact" && found.said.day < setting.today)) continue;
    if (
      /^\d+[./]\d+$/.test(tokens[index]?.key ?? "") &&
      !tokens.some((token, at) => at !== index && token.kind === "number")
    ) {
      continue;
    }
    const lead = /^(?:в|с|со|до|на)$/.test(tokens[index - 1]?.key ?? "") ? 1 : 0;
    return { rest: without(tokens, index - lead, found.end), said: found.said };
  }
  // `план зп 180000 5`, `план 5 зп 180000`: the short number at an edge, when another one is the amount.
  for (const edge of [tokens.length - 1, 0]) {
    const rest = without(tokens, edge, edge + 1);
    const token = tokens[edge];
    if (token === undefined || token.fixed || !/^\d{1,2}$/.test(token.key)) continue;
    if (scanAmounts(rest, setting.held).length === 0) continue;
    const day = Number(token.key);
    return day < 1 || day > 31 ? "no_such_day" : { rest, said: { type: "calendar", day } };
  }
  // `зп каждый месяц 5 180000`. The number of `iPhone 15 9000` is a part of the name.
  const at = (scanAmounts(tokens, setting.held).at(-1)?.start ?? 0) - 1;
  const [name, token] = [tokens[at - 1], tokens[at]];
  if (token?.kind === "number" && DAY_NUMBER.test(token.key) && name?.kind === "word" && !isLatin(name)) {
    const start = /^(?:до|к)$/.test(name.key) ? at - 1 : at;
    return { rest: without(tokens, start, at + 1), said: { type: "calendar", day: Number(token.key) } };
  }
  return { rest: tokens, said: null };
}

const DAY_NUMBER = /^(?:[1-9]|[12]\d|3[01])$/;

type Named = { readonly words: readonly Token[]; readonly account: KnownAccount | null; readonly amount: Candidate };

/** Takes the amount and an account such as `на карту` out of a schedule. */
function accountIn(tokens: readonly Token[], amount: Candidate, income: boolean, setting: Setting): Named {
  const remains = remainsOf(tokens, amount);
  const words = [...remains.before, ...remains.after];
  const lead = income ? /^(?:на|в)$/ : /^(?:с|со|из)$/;
  for (const [index, token] of words.entries()) {
    const hit = lead.test(token.key) ? accountAt(words, index + 1, setting) : null;
    if (hit === null) continue;
    const account = settleAccount(hit, { written: amount.currency, usual: setting.bareCurrency });
    const fits = account !== null && (amount.currency === null || amount.currency === account.currency);
    return { words: without(words, index, hit.end), account: fits ? account : null, amount };
  }
  return { words, account: null, amount };
}

/** Empty when nothing is named. `led` when a verb or a title outside of the words governs them: `жду: зарплату`. */
function nameOfSchedule(words: readonly Token[], income: boolean, led: boolean): string {
  const said = income
    ? [EXPECTED, INTENDED, MUST, TO_ARRIVE, COMING, WILL_BE, WILL_GIVE, WILL_PAY, GIVES, PAYS, TO_ME, MONEY]
    : [INTENDED, MUST, WILL_BE, PAYING, TO_ME];
  const kept = words.filter(
    ({ key }, index) =>
      !said.some((set) => set.has(key)) &&
      !/^(?:доход(?:ов|ам)|теперь)$/.test(key) &&
      !(index === 0 && SETS_UP.test(key)),
  );
  // `платёж за интернет` is the internet, while `платёж по кредиту` would be nothing without its first word.
  const isLed =
    /^(?:платежи?|расходы?|доходы?|приход|про|об?)$/.test(kept[0]?.key ?? "") &&
    kept.length > 1 &&
    !/^(?:по|от|из|с)$/.test(kept[1]?.key ?? "");
  const colon = kept.findIndex((token) => token.key === ":");
  // `обязательные платежи: аренда 45000`.
  const isTitled = colon > 0 && arrangementOf(kept.slice(0, colon)) !== null;
  // `у меня каждый месяц аренда 65000`.
  const isMine = kept[0]?.key === "у" && /^(?:меня|нас)$/.test(kept[1]?.key ?? "") && kept.length > 2;
  const start = isTitled ? colon + 1 : isMine || (isLed && kept[1]?.key === ":") ? 2 : isLed ? 1 : 0;
  const governed = led || start > 0 || kept.length < words.length;
  // `напоминай об оплате интернета`.
  return noteOf({ before: kept.slice(start), after: [] }, { led: governed }).replace(/^оплате (?=.)/iu, "оплата ");
}

const LIMIT = /^(?:(?:лимит|бюджет)[ауы]?|ограничь|ограничить|ограничение)$/;
/** `тариф без лимита 900`, `штраф за превышение лимита 2000`: with an amount this form names a purchase. */
const LIMIT_OF = /^(?:лимита|бюджета)$/;
export const REMOVES_LIMIT =
  /^(?:убери|убрать|удали|удалить|сними|снять|отмени|отменить|без|нет|сбрось|сбросить|выключи)$/;
/** With `на 5000` these change the limit by that much, with `до 5000` they set it. */
const RAISES = /^(?:увелич|подн[ия]|повы[сш]|расшир)/;
const LOWERS = /^(?:уменьш|сни[зж]|пони[зж]|сокра[тщ]|уре[зж])/;
const TO_LIMIT = /^(?:лимит|бюджет)у$/;
/** Words that say nothing about the category: `лимит на кафе теперь 15000`, `лимит на кафе мало, поставь 12000`. */
const ASIDE = /^(?:теперь|сейчас|отныне|пожалуйста|стал|это|мало|маловато|много|многовато|(?:до|при)бав.*)$/;
/** `лимит на кафе превышен на 500`, `перебрал лимит на кафе на 500`. */
const OVERSPENT = /^(?:превы[сш]|исчерпа|закончил|наруш|перерасход|перебор|перебра|был$)/;
const SETS = wordSet(
  "поставь поставить установи установить сделай сделать задай задать измени изменить хочу хотим тратить трачу новый мой месячный максимум уложиться надо нужно",
  "поменяй поменять обнови обновить скорректируй скорректировать исправь исправить поправь поправить пусть будет",
  "смени сменить замени заменить переделай переделать давай давайте ставь ставим ставлю",
);
/** `подними лимит на кафе до 25000`, `измени лимит на кафе на 25000`: about one limit that is there already. */
export function changesLimit(tokens: readonly Token[], setting: Setting): boolean {
  const limit = readLimit({ tokens, tag: null, around: {} }, setting);
  const isOrder = tokens.some(({ key }) => [RAISES, LOWERS, CHANGES].some((verb) => verb.test(key)));
  return limit?.type === "limit" && (limit.by !== undefined || isOrder);
}
const CHANGES = /^(?:измени|поменя|обнови|скорректир|исправ|поправ)/;

/** An order that lacks its amount: `поставь лимит на кафе`. */
const PUTS = /^(?:постав|установ|зада[йт]|измени|поменя|обнови|скорректир|исправ|поправ|смени|замени|переделай|давай)/;
/** Not one category: the bot keeps no limit for everything at once. */
const EVERYTHING = /^(?:на )?(?:общий|все|всё|всего|месяц|все траты|все расходы|траты|расходы|категори[яюи])$/;

/** `лимит на еду 30000`, `не больше 30000 на еду в месяц`, `убери лимит на еду`. */
export function readLimit(typed: Line, setting: Setting): LimitPhrase | Reading | null {
  const line = { ...typed, tokens: withoutPast(typed.tokens, setting) ?? typed.tokens };
  const priced = scanAmounts(line.tokens, setting.held).length > 0;
  const named =
    line.around.sets === "limit" ||
    line.tokens.some((token) => LIMIT.test(token.key) && !(priced && LIMIT_OF.test(token.key)));
  const past = line.tokens.some((token) => isSpendingVerb(token.key) && !SETS.has(token.key));
  if (!named && (past || !isCeiling(line.tokens, setting))) return null;
  // `был 5000`, `потратил весь лимит 5000`, `лимит на кафе остаток 500` tell what has happened to it.
  const isOver = ({ key }: Token) => OVERSPENT.test(key) || (priced && /^оста(?:ток|л)/.test(key));
  if (named && (past || line.tokens.some(isOver))) return unclear("not_understood");
  // Limits are monthly.
  if (line.tokens.some((token) => /^(?:неделю|недельный|день|дневной|год|годовой)$/.test(token.key))) {
    return unclear("not_understood");
  }
  const removes = line.tokens.some((token) => REMOVES_LIMIT.test(token.key));
  // `добавь 5000 к лимиту на кафе`, while `добавь лимит на кафе` sets one.
  const adds = line.tokens.some((token) => TO_LIMIT.test(token.key));
  const raises = adds || line.tokens.some((token) => RAISES.test(token.key));
  const lowers = line.tokens.some((token) => LOWERS.test(token.key));
  const month = peelMonthOfLimit(peelMonthly(line.tokens).rest);
  // `15000 вместо 10000`: the old limit says nothing.
  const old = findPhrase(month, ["вместо"]);
  const rest = (old > 0 ? month.slice(0, old) : month).filter((token, index) => {
    if (token.key === "к" && TO_LIMIT.test(month[index + 1]?.key ?? "")) return false;
    if ([LIMIT, REMOVES_LIMIT, RAISES, LOWERS, ASIDE].some((words) => words.test(token.key))) return false;
    return !SETS.has(token.key) && !/^(?:не|больше|более|выше|месяц)$/.test(token.key);
  });
  const choice = chooseAmount(rest, scanAmounts(rest, setting.held));
  if (choice.type === "unclear") return unclear(choice.reason);
  const amount = choice.type === "amount" ? choice.candidate : null;
  const remains = remainsOf(rest, amount);
  const words = [...remains.before, ...remains.after];
  const subject = subjectOf(words, setting, line.tag);
  // `кофе 350, лимит на кафе`: a name that goes on after a comma was no name of a category, and a question sets nothing.
  const goesOn = words.some(({ key }, index) => /^[,.;]$/.test(key) && index > 0 && index < words.length - 1);
  if ((goesOn && subject.id === undefined) || (priced && line.tokens.at(-1)?.key === "?"))
    return unclear("not_understood");
  if (subject.name === "" || EVERYTHING.test(subject.name.toLowerCase())) {
    if (named && amount === null) return null;
    return unclear(amount === null ? "not_understood" : "no_category");
  }
  const shared = {
    type: "limit",
    categoryName: subject.name,
    ...(subject.id === undefined ? {} : { categoryId: subject.id }),
  } as const;
  if (amount === null) {
    if (removes) return { ...shared, amountMinor: null, currency: null };
    if (line.tokens.some((token) => PUTS.test(token.key))) return unclear("no_amount");
    // `лимит на еду` without a number asks how much is left.
    return {
      type: "question",
      about: "limit",
      subject: subject.name,
      period: null,
      ...(subject.id === undefined ? {} : { categoryId: subject.id }),
    };
  }
  // `лимит на еду какой, кофе 350` asks, so the number is no limit.
  if (line.tokens.some(({ key }) => /^(?:как(?:ой|ие|ая)|что|сколько|где|когда)$/.test(key))) {
    return unclear("not_understood");
  }
  const amountMinor = minorOf(amount.value, amount.currency, setting.bareCurrency);
  if (amountMinor === null || amountMinor < 0) return unclear("bad_amount");
  // `увеличь лимит на кафе на 5000`.
  const apart = adds || rest[amount.start - 1]?.key === "на";
  if (apart && raises !== lowers && !removes) {
    return { ...shared, amountMinor, currency: amount.currency, by: raises ? "more" : "less" };
  }
  return { ...shared, amountMinor: amountMinor === 0 || removes ? null : amountMinor, currency: amount.currency };
}

/** `на ноябрь`, `в этом месяце`, `с декабря`: a limit is the same in every month. */
function peelMonthOfLimit(tokens: readonly Token[]): readonly Token[] {
  const place = tokens.findIndex((token, index) => {
    const next = tokens[index + 1]?.key ?? "";
    const isMonth =
      monthOf(next) !== null || (/^(?:эт|следующ|текущ)/.test(next) && /^месяц/.test(tokens[index + 2]?.key ?? ""));
    return /^(?:на|во?|за|со?)$/.test(token.key) && isMonth;
  });
  if (place === -1) return tokens;
  return without(tokens, place, place + (monthOf(tokens[place + 1]?.key) === null ? 3 : 2));
}

/** `не больше 5000 на такси`, `хочу тратить на еду 30000 в месяц`, `максимум 30000 на еду`. */
function isCeiling(tokens: readonly Token[], setting: Setting): boolean {
  const has = (...words: readonly string[]) => words.some((word) => findPhrase(tokens, [word]) !== -1);
  if (["больше", "более", "выше"].some((word) => findPhrase(tokens, ["не", word]) !== -1)) return true;
  if (has("тратить")) return (has("не") && has("больше", "более")) || peelMonthly(tokens).found;
  if (has("уложиться")) return true;
  if (namesBudget(tokens, setting) === "category") return true;
  // `кафе до 10000 в месяц`, while `аренда 45000 каждый месяц до 5 числа` says the day.
  const [amount, other] = scanAmounts(tokens, setting.held);
  if (other === undefined && tokens[(amount?.start ?? 0) - 1]?.key === "до" && amount?.end !== undefined) {
    const isDay = amount.currency === null && DAY_NUMBER.test(tokens[amount.start]?.key ?? "");
    return peelMonthly(tokens).found && !isDay;
  }
  if (!has("максимум")) return false;
  return (
    peelMonthly(tokens).found || tokens.some((_, index) => categoryOf(tokens.slice(index, index + 1), setting) !== null)
  );
}

/**
 * `на продукты 20000 в месяц`: what a category may cost, while `на интернет 2500 в месяц` without such a category may be
 * a payment as well. With a day, `на интернет 2500 в месяц 15 числа`, it is one.
 */
function namesBudget(tokens: readonly Token[], setting: Setting): "category" | "anything" | null {
  if (!tokens.some(({ key }, index) => MONTH.test(key) && tokens[index - 1]?.key === "в")) return null;
  const { rest } = peelMonthly(tokens);
  const [amount, other] = scanAmounts(rest, setting.held);
  if (rest[0]?.key !== "на" || amount === undefined || amount.start === 1 || other !== undefined) return null;
  const words = [...rest.slice(1, amount.start), ...rest.slice(amount.end)];
  if (categoryOf(words, setting) !== null) return "category";
  const day = findScheduledDay(words, setting);
  return day !== "no_such_day" && day.said === null ? "anything" : null;
}

/** The category the words are about: its own name when it exists, otherwise the words in the nominative. */
export function subjectOf(
  words: readonly Token[],
  setting: Setting,
  tag: string | null = null,
): { readonly name: string; readonly id?: string } {
  const isSaid = (token: Token) => token.kind !== "mark" && !PREPOSITIONS.has(token.key);
  const start = words.findIndex(isSaid);
  const end = words.length - [...words].reverse().findIndex(isSaid);
  const own = start === -1 ? [] : words.slice(start, end);
  const said = tag === null ? own : tokenize(tag);
  const category = categoryOf(said, setting);
  if (category !== null) return { name: category.name, id: category.id };
  // `на категорию кафе`, `по категории «Кафе»`: the name is what follows.
  const label = tag === null ? own.findIndex(({ key }) => /^категори[яюи]$/.test(key)) : -1;
  if (label !== -1 && own.length > 1)
    return subjectOf(label === own.length - 1 ? own.slice(0, label) : own.slice(label + 1), setting);
  return { name: tag ?? noteOf({ before: words.slice(0, end), after: [] }, { led: true }) };
}

const WAS = /^был[аио]?$/;
const NOW_IS = /^(?:стал[аио]?|теперь|сейчас|остал(?:ся|[аио]сь))$/;

/** `на карте было 45000, стало 40000` without what was there before. Null for a text that tells of no change. */
function withoutPast(tokens: readonly Token[], setting: Setting): readonly Token[] | null {
  const was = tokens.findIndex((token) => WAS.test(token.key));
  const now = tokens.findIndex((token, index) => index > was && NOW_IS.test(token.key));
  if (was === -1 || now === -1) return null;
  const [old, last, more] = scanAmounts(tokens, setting.held);
  if (old === undefined || last === undefined || more !== undefined || old.end > now || last.start < now) return null;
  const isOld = (index: number) => index === was || (index >= old.start && index < old.end);
  return tokens.filter((token, index) => !isOld(index) && !(token.kind === "mark" && index < now));
}

const HOLDS =
  /^(?:баланс[ые]?|остаток|остатки|осталось|остался|осталась|остались|(?:(?:пере|по|под)считал|сверил)[аи]?|накоп(?:ил(?:[аи]|ось)?|лено))$/;
const NOW = wordSet(
  "сейчас щас сегодня теперь уже есть лежит лежат у меня нас всего еще итого там текущий равен составляет должно быть стал стало стала",
  "оказалось оказался оказалась фактически реально что вышло получилось ровно точно",
);
/** `по факту на карте 45000`. */
const IN_FACT = ["на самом деле", "по факту", "в реальности", "в итоге"].map((words) => words.split(" "));
/** `начальный баланс: карта 45000`, `поставь баланс карты 45000`. */
const OPENS_BALANCE = wordSet(
  "начальный начальные стартовый стартовые установи установить поставь поставить обнови обновить скорректируй",
  "скорректировать поправь поправить исправь исправить измени изменить поменяй поменять новый",
  "реальный фактический правильный верный точный настоящий",
);

/** `на сегодня`, `на 12 ноября` beside a balance. */
export function peelAsOf(
  tokens: readonly Token[],
  setting: Setting,
): { readonly rest: readonly Token[]; readonly isNow: boolean } {
  for (const [index, token] of tokens.entries()) {
    const found = token.key === "на" ? dayAt(tokens, index + 1, setting.today) : null;
    if (found === null) continue;
    const settled = latestDay(found.said, setting.today);
    return { rest: without(tokens, index, found.end), isNow: "day" in settled && settled.day === setting.today };
  }
  return { rest: tokens, isNow: true };
}

/** Places for money that name no account: `на счету 5000`, `в кошельке 3000`. */
const HOLDING_PLACE = /^(?:счете|счету|счетах|карте|карточке|кошельке|вкладе|депозите|копилке|руках|наличных)$/;

/** `остаток наличные 5000`, `на карте сейчас 12000`, `наличных осталось 5000`, `у меня 5000 наличными`. */
export function readBalance(typed: Line, setting: Setting): BalancePhrase | Reading | null {
  const tokens = IN_FACT.reduce((left, words) => {
    const place = findPhrase(left, words);
    return place === -1 ? left : without(left, place, place + words.length);
  }, typed.tokens);
  const changed = withoutPast(tokens, setting);
  const line = { ...typed, tokens: changed ?? tokens };
  // `пополнил баланс телефона 300` is a payment.
  const isSpent = (token: Token, index: number) =>
    // `на карте вышло 45000`.
    isSpendingVerb(token.key) && !(token.key === "вышло" && HOLDING_PLACE.test(line.tokens[index - 1]?.key ?? ""));
  if (line.tag !== null || line.tokens.some((token, index) => isSpent(token, index) || SENDING_WORDS.has(token.key))) {
    return null;
  }
  if (saysDebt(line.tokens, setting) || isHeldTogether(line.tokens)) return unclear("bad_balance");
  const owes = line.tokens.some(
    ({ key }, index) => key === "минусе" || (key === "минус" && line.tokens[index - 1]?.key === "в"),
  );
  const said = owes || line.around.sets === "balance" || line.tokens.some((token) => HOLDS.test(token.key));
  const isAside = (token: Token) =>
    HOLDS.test(token.key) ||
    NOW.has(token.key) ||
    MONEY.has(token.key) ||
    token.key === "минусе" ||
    (said && OPENS_BALANCE.has(token.key));
  const dated = said ? peelAsOf(line.tokens, setting) : { rest: line.tokens, isNow: true };
  const rest = dated.rest.filter((token) => !isAside(token));
  const place = findAccount(rest, said ? /^(?:на|в|по)$/ : /^(?:на|в)$/, setting);
  // What an account held some day ago says nothing about now.
  if (!dated.isNow) return unclear("bad_balance");
  const words = place === null ? rest : without(rest, place.start, place.end);
  const amounts = scanAmounts(words, setting.held);
  const [found] = amounts;
  if (found === undefined) return null;
  if (amounts.length > 1) {
    // `остатки: евро 300, рубли 5000` were not spent, while `остаток за диван 5000 картой, 2 платежа` was.
    const isStated = place !== null && /^(?:балансы?|остат(?:ок|ки))$/.test(line.tokens[0]?.key ?? "");
    return isStated && line.tokens.every(({ key }) => key !== "за") ? unclear("bad_balance") : null;
  }
  const amount: Candidate = owes ? { ...found, sign: "-" } : found;
  // `картой в итоге 1500` was paid, while `наличными сейчас 5000` is what there is.
  const named = place === null ? undefined : rest[place.from];
  const isPaid = named !== undefined && isPaidWith(named, setting) && !line.tokens.some(({ key }) => NOW_IS.test(key));
  const now = rest.length < typed.tokens.length && !isPaid;
  // `у меня 500 евро`, `было 45000, стало 40000`.
  const has =
    (changed !== null || line.tokens.some((token) => token.key === "есть" || token.key === "меня")) &&
    words.length === amount.end - amount.start;
  // `хлеб 90, теперь 5000`: a new price, or what is left.
  if (!said && place === null && line.tokens[0]?.key === "теперь" && words.length === amount.end - amount.start) {
    return unclear("bad_balance");
  }
  if (!said && !has && (place === null || amount.sign === "+" || !(now || isSaidToHold(rest, place)))) return null;
  const remains = remainsOf(words, amount);
  // `измени баланс карты на 45000`.
  const isTied = (token: Token) => (owes && token.key === "в") || (said && token === remains.before.at(-1));
  const spare = [...remains.before, ...remains.after].filter(
    (token, index, all) =>
      token.kind === "word" &&
      !FILLERS.has(token.key) &&
      !(isTied(token) && /^(?:на|в|до)$/.test(token.key)) &&
      // `на карте 45000 после зарплаты`.
      ![token.key, all[index - 1]?.key].includes("после"),
  );
  // `остаток на карте сбер 5000` with no such account.
  if (said && place !== null && place.hit === null && spare.length === 1 && isBankName(spare[0]?.key ?? "")) {
    return balanceOf(joinTokens([...rest.slice(place.from, place.end), ...spare]), null, amount, setting);
  }
  if (place !== null && spare.length > 0) {
    // `на карте было 5000`, `вчера на карте 5000` are about the past.
    const isPast = peelDay(spare, setting.today).rest.every((token) => WAS.test(token.key));
    // `у жены на карте 5000`, `на карте жены 5000`: that card is not in the ledger.
    const isOfOther = (line.tokens[0]?.key === "у" || spare.every(isPersonFrom)) && isSaidToHold(rest, place);
    const isHeld = isPast || isOfOther || (said && !isPaidThrough(rest, place, spare, setting));
    return isHeld ? unclear("bad_balance") : null;
  }
  if (place?.hit == null) {
    // `на зарплатной карте 5000` with no such account: any of them may be meant.
    if (place !== null && place.end > place.from + 1) return balanceOf("", null, amount, setting);
    const isCash = place !== null && isCashWord(rest[place.from]?.key ?? "");
    return isCash ? balanceOf(CASH_NAME, null, amount, setting) : namelessBalance(line, spare, amount, setting);
  }
  const account = settleAccount(place.hit, { written: amount.currency, usual: setting.bareCurrency });
  return balanceOf(nameOf(place.hit, account, rest.slice(place.from, place.end)), account, amount, setting);
}

/** Where the account is said, with its preposition. `hit` is null for `на счету`, which names none. */
type Place = { readonly start: number; readonly from: number; readonly end: number; readonly hit: AccountHit | null };

function findAccount(tokens: readonly Token[], leads: RegExp, setting: Setting): Place | null {
  for (const [index, token] of tokens.entries()) {
    const lead = leads.test(token.key) ? 1 : 0;
    if (token.kind !== "word" || (lead === 0 && (isCounted(tokens, index) || PREPOSITIONS.has(token.key)))) continue;
    const hit = accountAt(tokens, index + lead, setting);
    if (hit !== null) return { start: index, from: index + lead, end: hit.end, hit };
    const isPlace = lead === 1 ? HOLDING_PLACE.test(tokens[index + 1]?.key ?? "") : token.key === "наличных";
    if (isPlace && setting.knowsAccounts) return { start: index, from: index + lead, end: index + lead + 1, hit: null };
    // `на зарплатной карте 5000`, `на валютном счёте 300`.
    const isDescribed = lead === 1 && /(?:[ое][мй]|[иы]х)$/.test(tokens[index + 1]?.key ?? "");
    if (isDescribed && HOLDING_PLACE.test(tokens[index + 2]?.key ?? "") && setting.knowsAccounts)
      return { start: index, from: index + 1, end: index + 3, hit: null };
  }
  return null;
}

/** Without `остаток` the form of the word says that the money is there: `на карте`, `наличных`. */
function isSaidToHold(tokens: readonly Token[], place: Place): boolean {
  const said = tokens.slice(place.from, place.end).map((token) => token.key);
  const names = (place.hit?.accounts ?? []).flatMap(({ name }) => tokenize(name).map((word) => word.key));
  // `свой` ends like `рублёвой` and says nothing. `3000 на наличные` goes there: a name as it is called is no place.
  const words = said.filter((word) => !MINE.test(word) && word !== "наличные" && !names.includes(word));
  if (place.from === place.start) return words[0] === "наличных";
  return words.some((word) => /(?:[ыи]х|[ая]х|ой|ей|[ое]м|[еи])$/.test(word) || word === "счету");
}

/**
 * `остаток за диван картой 5000`, `остаток зп на карту 50000`: the account is where the money went from or came to. In
 * `остаток на карте после обеда 5000` it holds the money, so nothing was paid.
 */
function isPaidThrough(tokens: readonly Token[], place: Place, spare: readonly Token[], setting: Setting): boolean {
  if (/^(?:с|со|из)$/.test(tokens[place.start - 1]?.key ?? "")) return true;
  if (spare.some(({ key }, index) => key === "за" && monthOf(spare[index + 1]?.key) === null)) return true;
  const [first] = tokens.slice(place.from);
  return (
    (first !== undefined && isPaidWith(first, setting)) || (place.from > place.start && !isSaidToHold(tokens, place))
  );
}

const OWED = /^(?:долг|задолженность)$/;
const LOAN = /^(?:кредит(?!к)|ипотек|рассрочк|займ)/;

/** `долг по кредитке 15000`, `остаток по кредиту 300000`: what is owed was not paid today. */
function saysDebt(tokens: readonly Token[], setting: Setting): boolean {
  const words = tokens.filter((token) => token.kind === "word" && !FILLERS.has(token.key));
  const [first, lead, next] = words;
  if (first?.key === "остаток" && lead?.key === "долга") return true;
  // `долг кредитка 15000`, `по кредитке долг 15000`.
  const [named, more] = words.filter(({ key }) => !OWED.test(key) && !NOW.has(key) && key !== "по");
  const isOfCard = more === undefined && /^кредитк/.test(named?.key ?? "");
  if (isOfCard && words.some(({ key }) => OWED.test(key))) return true;
  if (next === undefined || !/^(?:по|на)$/.test(lead?.key ?? "")) return false;
  if (LOAN.test(next.key)) return /^(?:долг|задолженность|остаток|баланс)$/.test(first?.key ?? "");
  const isOwn = isAccountWord(next.key) || accountAt(tokens, tokens.indexOf(next), setting) !== null;
  return isOwn && OWED.test(first?.key ?? "");
}

/** `на двух картах 50000`, `всего на картах 50000`: every account has a balance of its own. */
function isHeldTogether(tokens: readonly Token[]): boolean {
  const words = tokens.filter((token) => token.kind === "word" && !FILLERS.has(token.key));
  const place = words.findIndex((token) => /^(?:карт|карточк|счет|вклад)ах$/.test(token.key));
  const isCounting = ({ key }: Token) => /^(?:на|дву?х|трех|обеих|обоих|всех|наших|моих|общий|вместе)$/.test(key);
  const others = words.filter((token, index) => index !== place && !isCounting(token));
  const isSaid = (token: Token) =>
    [NOW, MONEY].some((set) => set.has(token.key)) || HOLDS.test(token.key) || currencyWord(token) !== null;
  return place > 0 && others.every(isSaid);
}

/** `остаток на сбере 5000` with no such account, or `баланс 5000` with only one account to mean. */
function namelessBalance(line: Line, spare: readonly Token[], amount: Candidate, setting: Setting): Reading | null {
  const name = tidy(joinTokens(spare.filter((token) => !PREPOSITIONS.has(token.key))));
  if (name === "") {
    const fits = setting.accounts.filter(({ item }) => amount.currency === null || item.currency === amount.currency);
    const [only, more] = fits;
    if (only === undefined) return unclear("bad_balance");
    // Without a name the bot asks which of them is meant.
    return more === undefined
      ? balanceOf(only.item.name, only.item, amount, setting)
      : balanceOf("", null, amount, setting);
  }
  const accountLike = spare.some((token) => isAccountWord(token.key));
  // `баланс телефона 350` was topped up, while `баланс виза 5000` names an account.
  if (!accountLike && spare.some(({ key }) => isKnownThing(key) && !isExactThing(key))) return null;
  const strong =
    line.tokens.some((token) => token.key === "баланс") ||
    (line.around.sets === "balance" && spare.some((token) => isBankName(token.key))) ||
    (line.tokens[0]?.key === "остаток" && spare.length === 1 && !accountLike);
  if (strong || (accountLike && !setting.knowsAccounts)) return balanceOf(name, null, amount, setting);
  if (isAnyAccount(name) && setting.cashless.accounts.length > 0) {
    const hit = { ...setting.cashless, end: 0 };
    const account = settleAccount(hit, { written: amount.currency, usual: setting.bareCurrency });
    return balanceOf(account?.name ?? name, account, amount, setting);
  }
  // `остаток за ремонт 5000` is a payment, while `в кошельке осталось 5000` without such an account, `остаток на начало
  // месяца 5000` and `остаток от зарплаты 5000` record nothing.
  const isHeld = ({ key }: Token) =>
    /^(?:остал|накоп|минус|после$|начало$|конец$|прошл)/.test(key) || INCOME_NOUNS.has(key);
  const left = accountLike || line.tokens.some(isHeld);
  return left ? unclear("bad_balance") : null;
}

function balanceOf(accountName: string, account: KnownAccount | null, amount: Candidate, setting: Setting): Reading {
  const minor = minorOf(amount.value, amount.currency, account?.currency ?? setting.bareCurrency);
  if (minor === null) return unclear("bad_amount");
  return {
    type: "balance",
    accountName,
    ...(account === null ? {} : { accountId: account.id }),
    amountMinor: amount.sign === "-" && minor !== 0 ? -minor : minor,
    currency: amount.currency,
  };
}
