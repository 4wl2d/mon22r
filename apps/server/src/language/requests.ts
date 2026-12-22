import type { CommandName, CommandPhrase, Period, Reading, SocialPhrase } from "../intents.js";
import { minorOf, scanAmounts } from "./amounts.js";
import { partsOf } from "./dates.js";
import { type Line, unclear } from "./entries.js";
import { isPersonObject, isPersonTo } from "./forms.js";
import { isTotal } from "./lists.js";
import { findPeriod, wholeMonth } from "./periods.js";
import { HOW_MUCH, POLITE, readQuestion } from "./questions.js";
import type { Setting } from "./setting.js";
import { subjectOf } from "./standing.js";
import { hasWord, joinTokens, type Token, without } from "./tokens.js";
import { INCOME_NOUNS, isPastVerb, wordSet } from "./words.js";

/** What a whole message asks of the bot: a command in words, a pleasantry or a question. Nothing here records. */

const COMMANDS: Readonly<Record<CommandName, string>> = {
  undo: "отмени, отмена, отменить, удали, удали последнее, удали последнюю, убери последнее, убери последнюю, отмени последнее, отмени последнюю, удалить последнее, удали это, отмени это",
  last: "последние, последнее, история, записи, список, операции, все записи",
  accounts: "как дела с деньгами",
  limits: "лимиты по категориям",
  plans:
    "план на месяц, регулярные, регулярные расходы, ожидаемые доходы, подписки, все подписки, список подписок, какие подписки",
  repeat: "еще раз, повтор, то же самое, тоже самое, то же, еще раз то же самое, снова",
  remind: "напоминания, напоминание, напоминай, напоминать, напомни",
  invite: "совместный бюджет, общий бюджет, семейный бюджет, поделиться, вести вместе, приглашение, приглашения",
  people: "участники, люди, кто здесь, кто тут",
  export: "скачать",
  help: "как это работает, как работать, что делать, помоги, помогите",
  app: "app, mini app, миниапп",
  quick: "частые, частые записи, быстрые записи",
  today: "",
  week: "",
  month: "",
  find: "",
  restore: "",
};
const COMMAND_OF = new Map(
  Object.entries(COMMANDS).flatMap(([name, phrases]) =>
    phrases === "" ? [] : phrases.split(", ").map((phrase) => [phrase, name as CommandName] as const),
  ),
);

/** Words that may stand around the name of a command: `где все мои счета`, `какие есть команды`, `что там с лимитами`. */
const AROUND = wordSet(
  "список где какие какой какая есть как там что че чего по на с со в во за и я мы у меня нас ты все всю весь общий общие",
  "хочу можно нужно надо посмотреть увидеть глянуть глянь посмотри проверь проверить узнать текущие текущий сейчас еще вообще",
);

type Named = {
  readonly name: CommandName;
  readonly says: RegExp;
  /** Words that belong to the command but do not name it: `экспорт записей`. */
  readonly beside?: RegExp;
};

/** The first of these that every word fits. `баланс карты` and `приложение для спорта` say more than a command. */
const NAMED: readonly Named[] = [
  {
    name: "export",
    says: /^(?:экспорт|выгруз|скача(?:ть|й)$|csv$|excel$|эксел|ексел|таблиц)/,
    beside: /^(?:запис|трат|расход|доход|операци|данны|истори|отчет|файл|сохрани|сделай)/,
  },
  {
    name: "limits",
    says: /^(?:лимит|бюджет)/,
    beside:
      /^(?:остат|остал|поставь|поставить|установи|установить|задай|задать|измени|удали|убери|убрать|снять|категори|месяц)/,
  },
  {
    name: "plans",
    says: /^(?:план(?:ы|ов|а[мх]|е)?|платеж(?:и|ей|а[мх])|регулярн\S+|предстоящ\S+|запланирован\S+|обязательн\S+)$/,
    beside: /^(?:ожидаем|ближайш|будущ|расход|доход|трат)/,
  },
  {
    name: "accounts",
    says: /^(?:счет(?:а|ов|а[мх])?|баланс\S*|остат(?:ок|к[иа][мх]?|ков)|кошельк(?:и|ах)|ден(?:ьг\S+|ег)|баб(?:ки|ок|кам|ло|лу))$/,
  },
  {
    name: "help",
    says: /^(?:помощь|помочь|справк\S+|команд\S*|меню|инструкци\S+|подсказк\S+|примеры|help|умеешь|можешь|пользоваться|функции|начать)$/,
    beside: /^(?:бот|тобой|доступн|записыв|расскажи|объясни)/,
  },
  {
    name: "invite",
    says: /^приглашени[ея]$/,
    beside: /^(?:отправь|создай|сделай|ссылк|новое)/,
  },
  {
    name: "app",
    says: /^(?:приложени[ея]|настройк\S+|график\S*|диаграмм\S+)$/,
    beside: /^(?:мини|открыть|трат|расход)/,
  },
  { name: "quick", says: /^(?:кнопк\S+|клавиатур\S+|шаблоны)$/, beside: /^(?:быстр|част|включи|верни)/ },
  {
    name: "last",
    says: /^(?:последн\S+|истори[яию]|список)$/,
    beside: /^(?:запис|трат|расход|доход|операци|покупо?к)/,
  },
];

const HELLO = wordSet(
  "привет приветик приветствую здравствуй здравствуйте здарова здорово хай hi hello hey ку салют start",
);
const HELLO_PHRASE =
  /^(?:как (?:(?:твои|у тебя) )?(?:дела|жизнь|поживаешь|ты)|добр(?:ый|ое|ой) (?:день|вечер|утро|утречко)|доброго (?:дня|вечера|утра)|с добрым утром|всем привет)$/;
const BYE =
  /^(?:пока(?: пока)?|до (?:свидания|завтра|встречи|скорого)|(?:спокойной|доброй) ночи|хорошего (?:дня|вечера)|прощай|увидимся)$/;
const THANKS = wordSet(
  "спасибо спс пасиб спасибки благодарю мерси thanks thx сенкс супер отлично класс круто молодец ок окей хорошо понял поняла понятно ясно",
);
const THANKS_MORE = wordSet("большое огромное тебе вам все очень");
/** `классный бот`, `ты лучший`, `мне очень нравится`. */
const PRAISE = /^(?:классн|крут|хорош|отличн|удобн|умн|лучш|полезн|нравит|нравишь|люблю|молодец|супер)/;
const PRAISED = wordSet("мне этот ты вы бот тебя очень такой самый просто это приложение штука");
/** `всё верно`, `это всё`, `вот и всё`: said about what the bot has written. */
const AGREED =
  /^(?:(?:да|ну|вот|и|это|пока|теперь|сейчас|вроде|на сегодня|у меня) )*(?:все(?: (?:верно|правильно|точно|так|сошлось|сходится|записано|на сегодня|пока|теперь))?|верно|правильно|именно|точно|так и есть)$/;
/** Nothing to write down and nothing to answer. */
const EXCLAMATION = /^(?:стоп|хватит|блин|черт|упс|ох|ого|вау|эй|ау|алло|отстань|забудь|отбой|не надо|не нужно)$/;
/** `сегодня ничего не тратил`, `вчера трат не было`, `без трат`. */
const NO_SPENDING =
  /^(?:(?:я|мы|пока|еще|вообще|ничего|нигде) )*(?:не (?:по|ис)?трати(?:л|ла|ли)(?:сь|ся)?(?: ничего| ни копейки)?|(?:никаких )?(?:трат|расходов) (?:пока )?(?:не было|нет)|(?:не было|без) (?:трат|расходов))$/;

/** `сравни с прошлым месяцем`: the screens of the month and of the week do that. */
const COMPARE =
  /^сравн(?:и|ить|ение)(?: (?:мои|траты|расходы|этот|эту|текущ\S+|месяц\S*|недел\S+|прошл\S+|предыдущ\S+|с|со|и))+$/;
/** `создай категорию Дети`, `добавь счёт сбер`, `новая категория`, while `новый счёт за свет` is a bill. */
const CREATE =
  /^(?:(?:созда(?:й|ть)|добав(?:ь|ить)|завед?(?:и|ести)|сдела(?:й|ть)|открой|нов(?:ый|ая|ую)|хочу|можно|как|мне|еще) )+(категори[яюи]|счет|карту)(?! за )(?: |$)/;

/** A greeting, thanks or a farewell and nothing else. */
export function readPleasantry(tokens: readonly Token[]): SocialPhrase | null {
  const plain = plainWords(tokens);
  if (plain.length === 0) return null;
  // `привет, как дела?`, `спасибо, до завтра`.
  const said = plain.findIndex(({ key }) => !HELLO.has(key) && !THANKS.has(key) && !THANKS_MORE.has(key));
  const phrase = said === -1 ? "" : keysOf(plain.slice(said));
  if (BYE.test(phrase)) return { type: "hello", mood: "bye" };
  // `это всё, спасибо`.
  const agreed = keysOf(plain.filter(({ key }) => !THANKS.has(key) && key !== "большое"));
  if (AGREED.test(agreed)) return hasWord(tokens, THANKS) ? { type: "thanks" } : { type: "thanks", mood: "agreed" };
  if (HELLO_PHRASE.test(phrase) || (phrase === "" && plain.every(({ key }) => HELLO.has(key))))
    return { type: "hello" };
  if (phrase === "" && hasWord(plain, THANKS) && !hasWord(plain, HELLO)) return { type: "thanks" };
  const words = tokens.filter(({ kind }) => kind === "word");
  const praises =
    words.length > 1 && words.some(({ key }) => PRAISE.test(key)) && words.some(({ key }) => PRAISED.has(key));
  const isPraise = praises && words.every(({ key }) => PRAISE.test(key) || PRAISED.has(key) || POLITE.has(key));
  return isPraise && words.length === tokens.filter(({ kind }) => kind !== "mark" && kind !== "emoji").length
    ? { type: "thanks", mood: "praise" }
    : null;
}

function plainWords(tokens: readonly Token[]): readonly Token[] {
  return tokens.filter(({ key, kind }) => (kind === "word" || kind === "number") && !POLITE.has(key));
}

function keysOf(tokens: readonly Token[]): string {
  return tokens.map(({ key }) => key).join(" ");
}

/** A command, a pleasantry or a question, when that is all the message says. */
export function readRequest(line: Line, setting: Setting): Reading | null {
  const pleasantry = readPleasantry(line.tokens);
  if (pleasantry !== null) return pleasantry;
  const words = line.tokens.filter(({ kind }) => kind === "word" || kind === "number");
  const plain = plainWords(line.tokens);
  const phrase = keysOf(plain);
  if (phrase === "") return null;
  const name = COMMAND_OF.get(keysOf(words)) ?? COMMAND_OF.get(phrase);
  if (name !== undefined) return { type: "command", name };
  if (EXCLAMATION.test(phrase)) return unclear("not_understood");
  if (COMPARE.test(phrase)) return command(/недел/.test(phrase) ? "week" : "month");
  const created = CREATE.exec(phrase)?.[1];
  if (created !== undefined && !plain.some(({ kind }) => kind === "number")) {
    return unclear(created.startsWith("категори") ? "new_category" : "new_account");
  }
  const { period, rest } = timeIn(plain, setting);
  if (NO_SPENDING.test(keysOf(rest))) return { type: "hello", mood: "no_spending" };
  return (
    searchIn(line, FIND, setting) ??
    changeCommand(words) ??
    restoreCommand(line.tokens) ??
    remindCommand(words) ??
    inviteCommand(plain) ??
    (HOW_TO.test(phrase) ? command("help") : null) ??
    peopleCommand(plain) ??
    dueCommand(rest, period) ??
    reportCommand(line.tokens, setting) ??
    namedCommand(rest, period, setting) ??
    readQuestion(line, setting) ??
    searchIn(line, SHOW, setting) ??
    orderIn(line, setting)
  );
}

type Timed = { readonly period: Period | null; readonly rest: readonly Token[] };

function timeIn(tokens: readonly Token[], setting: Setting): Timed {
  const found = findPeriod(tokens, setting.today);
  return found === null
    ? { period: null, rest: tokens }
    : { period: found.period, rest: without(tokens, found.start, found.end) };
}

function command(name: CommandName, period: Period | null = null, query = ""): CommandPhrase {
  return { type: "command", name, ...(period === null ? {} : { period }), ...(query === "" ? {} : { query }) };
}

/** `экспорт за октябрь`, `покажи все счета`, `последние 10 записей`. */
function namedCommand(words: readonly Token[], period: Period | null, setting: Setting): Reading | null {
  const counts = words.filter(({ kind }) => kind === "number");
  const spoken = words.filter(({ kind }) => kind === "word");
  const named = NAMED.find(
    ({ says, beside }) =>
      spoken.some(({ key }) => says.test(key)) &&
      spoken.every(({ key }) => says.test(key) || beside?.test(key) === true || AROUND.has(key)),
  );
  if (named === undefined) {
    // `выгрузи траты на кафе`: the file has everything, and the bot says what it left out.
    const isFile = /^(?:экспорт|выгруз)/.test(spoken[0]?.key ?? "") && counts.length === 0;
    return isFile ? command("export", period, period === null ? joinTokens(words.slice(1)) : "") : null;
  }
  const { name } = named;
  if (name !== "last") {
    if (counts.length > 0) return null;
    // `баланс за октябрь` is what came and went then.
    const isPast = period !== null && period.unit !== "day" && period.to < setting.today;
    return command(name === "accounts" && isPast ? "month" : name, period);
  }
  const count = Number(counts[0]?.key ?? 0);
  const isCounted = counts.length === 1 && count > 0 && count <= 100 && /^последни[ех]$/.test(spoken[0]?.key ?? "");
  if (counts.length > 0 && !isCounted) return null;
  if (period === null && !isCounted) return command("last");
  // `история за октябрь`, `последние 5`, while `последние траты за октябрь` asks about the spending.
  if (spoken.some(({ key }) => isTotal(key))) return null;
  const list = { by: "latest", ...(isCounted ? { count } : {}) } as const;
  return { type: "question", about: "moved", subject: null, period, list };
}

const TAKE_BACK = /^(?:отмени|отменить|удали|удалить|убери|убрать|сотри|стереть)$/;
const CORRECT = /^(?:исправь|исправить|измени|изменить|поправь|поправить|поменяй|отредактируй|редактировать)$/;
const AGAIN = /^повтори(?:ть|те)?$/;
const LATEST =
  /^(?:последн(?:ий|яя|ее|юю)|сам(?:ую|ый|ое)|эт[уо]т?|мою|мой|запись|операцию|только|что|еще|раз|пожалуйста|мне)$/;
const FEW = /^(?:дв[ае]|три|четыре|пять|шесть|семь|восемь|девять|десять|об[ае]|пар[уы]|несколько)$/;
/** An entry of one kind: `удали последнюю трату`. */
const OF_KIND = /^(?:трату|расход|покупку|доход|перевод|возврат)$/;

/** `удали последнюю трату`, `повтори последний расход`, `повтори кофе`. Several entries at once open the list of them. */
function changeCommand(words: readonly Token[]): CommandPhrase | null {
  const [first, ...more] = words.filter(({ key }) => !/^(?:пожалуйста|давай|а|ну)$/.test(key));
  if (first === undefined) return null;
  const rest = more.filter(({ key }) => !LATEST.test(key));
  const isPlain = more.length > 0 && rest.every(({ key }) => OF_KIND.test(key));
  // `исправь последнюю запись`, `удали последние 2 записи`, `удали обе записи`: each has a button in that list.
  const isCount = ({ key, kind }: Token) => kind === "number" || FEW.test(key);
  const several = rest.every((token) => /^(?:последни[ех]|записи|записей|траты)$/.test(token.key) || isCount(token));
  const isCounted = rest.some(isCount) && rest.some(({ key }) => /^(?:запис|траты)/.test(key));
  const isSeveral = several && (isCounted || more.some(({ key }) => /^последн/.test(key)));
  if (CORRECT.test(first.key) ? isPlain : TAKE_BACK.test(first.key) && isSeveral && rest.length > 0)
    return command("last");
  if (words.some(({ kind }) => kind === "number")) return null;
  if (AGAIN.test(first.key)) return command("repeat", null, joinTokens(rest));
  return TAKE_BACK.test(first.key) && isPlain ? command("undo", null, joinTokens(rest)) : null;
}

const BRING_BACK = /^(?:верни|восстанови)(?:те)?$/;
/** Said before the request itself: `я передумал, верни кофе`. */
const BEFORE_REQUEST =
  /^(?:я|нет|не|надо|ой|стоп|а|и|ну|ладно|все-таки|передумал[аи]?|ошиб(?:ся|лась|ка|очка)|давай|пожалуйста|плиз|можешь|можно|как|хочу)$/;
/** `зря удалил, верни`, `верни, случайно стёрла`, `ой, не то удалил`. */
const BY_MISTAKE = /^(?:зря|случайно|нечаянно|ошибке|ошиб(?:ся|лась|очно)|то|ту)$/;
const TOOK_AWAY = /^(?:удалил|стерл?|убрал|отменил)[аи]?$/;
/** What the entry is called when nothing names it: `верни обратно`, `верни удалённую запись`. */
const TAKEN_AWAY =
  /^(?:обратно|назад|как|было|был[аи]?|все|это|эту|его|ее|их|запис[ьи]|трату|расход|покупку|последн\S+|удаленн\S+|стерт\S+|отмененн\S+|на|место|пожалуйста|плиз|плз|пж|мне|и|а)$/;

const LAST_CHANGE = /^(?:удалени\S+|отмену|исправлени\S+|изменени\S+|правку)$/;

/** `верни`, `восстанови запись`, `отмени удаление`, `верни кофе`: what was taken away or changed last. */
function restoreCommand(tokens: readonly Token[]): CommandPhrase | null {
  const words = tokens.filter(({ kind }) => kind !== "mark" && kind !== "emoji");
  if (words.some(({ key }) => BY_MISTAKE.test(key)) && words.some(({ key }) => TOOK_AWAY.test(key))) {
    const isAround = ({ key }: Token) =>
      [BY_MISTAKE, TOOK_AWAY, BRING_BACK, BEFORE_REQUEST, TAKEN_AWAY, /^по$/].some((pattern) => pattern.test(key));
    const isEntry = words.some(({ kind }) => kind !== "word");
    return isEntry ? null : command("restore", null, joinTokens(words.filter((word) => !isAround(word))));
  }
  const start = words.findIndex(({ key }) => !BEFORE_REQUEST.test(key));
  const [verb, ...said] = words.slice(Math.max(start, 0));
  const key = verb?.key ?? "";
  if (/^отмени(?:ть|те)?$/.test(key)) {
    const isChange = said.some((word) => LAST_CHANGE.test(word.key));
    return isChange && said.every((word) => LAST_CHANGE.test(word.key) || TAKEN_AWAY.test(word.key))
      ? command("restore")
      : null;
  }
  const isNamed = said.some((word) => !TAKEN_AWAY.test(word.key));
  if (!BRING_BACK.test(key) && (!/^(?:вернуть|восстановить)$/.test(key) || isNamed)) return null;
  // `верни кнопки` and `верни лимит` are about something else.
  if (said.some((word) => /^(?:кнопк|клавиатур|лимит|бюджет)/.test(word.key))) return null;
  return command("restore", null, joinTokens(said.filter(({ key }) => !TAKEN_AWAY.test(key))));
}

const REMINDERS = /^(?:напоминай(?:те)?|напоминать|напоминани\S+|напомни(?:те|ть)?|уведомлени\S+)$/;
const PART_OF_DAY = /^(?:утра|дня|вечера|ночи)$/;
const OFF =
  /^(?:не|отключи|отключить|выключи|выключить|убери|убрать|отмени|отменить|удали|спрячь|скрой|хватит|прекрати)$/;
const ABOUT_REMINDERS =
  /^(?:мне|больше|все|вечерн\S+|ежедневн\S+|каждый|каждое|день|вечер|вечером|по|вечерам|про|о|об|на|в|время|трат\S+|расход\S+|запис\S+|внести|вносить|пожалуйста|поставь|поставить|включи|включить|измени|перенеси|сделай|поменяй|хочу|можешь|настрой\S*|утра|дня|вечера|ночи|час\S*|ровно)$/;

/** `отключи напоминания`, `напоминай в 21:00`, `поставь напоминание на 9 вечера`; the time or `выключи` is the query. */
function remindCommand(words: readonly Token[]): CommandPhrase | null {
  const has = (pattern: RegExp) => words.some(({ key }) => pattern.test(key));
  const isAll = (pattern: RegExp) =>
    words.every(({ key }) => [pattern, OFF, ABOUT_REMINDERS].some((known) => known.test(key)) || AROUND.has(key));
  const isOff = has(OFF);
  if (isOff && has(/^(?:кнопк|клавиатур)/) && isAll(/^(?:кнопк|клавиатур|быстр|част)/)) {
    return command("quick", null, "выключи");
  }
  // The summary of the week is switched on the same screen.
  if (has(/^сводк/) && has(/^(?:включи|включить|выключи|выключить|отключи|отключить)$/)) return command("remind");
  // `напомни лимит на кафе` asks about it.
  if (!has(REMINDERS) || has(/^(?:лимит|бюджет)/)) return null;
  const at = words.findIndex(({ key }) => /^\d{1,2}(?:[:.]\d{2})?$/.test(key));
  const time = words[at];
  // `напомни завтра заплатить 5000 за интернет`, `напоминай про интернет 15 числа` are payments.
  if (without(words, at, at + 1).some(({ kind }) => kind === "number")) return null;
  if (time !== undefined) {
    const isTime = /:/.test(time.key) || /^(?:в|на)$/.test(words[at - 1]?.key ?? "");
    const part = words[at + 1]?.key ?? "";
    if (!isTime || /^(?:числ|го$|дн(?:ей|я$)|раз)/.test(part)) return null;
    // `напомни в 21:00 позвонить маме` is not about the evening reminder, and there is no other.
    const fits = isAll(/^\d|^(?:напомин|напомни|уведомлен)/);
    // `в 9 часов вечера`, `вечером в 9`.
    const after = /^час/.test(part) ? (words[at + 2]?.key ?? "") : part;
    const said = PART_OF_DAY.test(after) ? after : has(/^вечер/) ? "вечера" : "";
    return command("remind", null, fits ? `${time.key} ${said}`.trim() : "");
  }
  if (isOff) return isAll(REMINDERS) ? command("remind", null, "выключи") : null;
  // `напомни, сколько я потратил`, `напомни траты за вчера`.
  const isAsked = has(HOW_MUCH) || words.some(({ key }) => isPastVerb(key));
  if (isAsked || (/^напомни/.test(words[0]?.key ?? "") && words.some(({ key }) => isTotal(key)))) return null;
  return REMINDERS.test(words[0]?.key ?? "") || isAll(REMINDERS) ? command("remind") : null;
}

/** `как записать расход`, `как тобой пользоваться`. */
const HOW_TO =
  /^как (?:\S+ )?(?:записать|записывать|записывают|добавить|добавлять|внести|вносить|пользоваться|начать)(?: |$)/;

const PERSON =
  /^(?:жену|мужа|жене|мужу|человека|участника|партнера|партнершу|девушку|парня|пользователя|друга|подругу|семью|кого|кого-то|кого-нибудь)$/;

/** `пригласить жену`, `добавить человека`, `поделиться бюджетом`, `дать доступ мужу`. */
function inviteCommand(words: readonly Token[]): CommandPhrase | null {
  const spoken = words.filter(({ key }) => !/^(?:как|хочу|можно|я)$/.test(key));
  const [first, ...rest] = spoken;
  if (first === undefined || words.some(({ kind }) => kind === "number")) return null;
  const has = (pattern: RegExp) => rest.some(({ key }) => pattern.test(key));
  const isPerson = (token: Token) => PERSON.test(token.key) || isPersonObject(token);
  const person = rest.some((token) => isPerson(token) || isPersonTo(token));
  // `добавь маме подарок` is an entry.
  const onlyPerson =
    rest.some(isPerson) &&
    rest.every((token) => isPerson(token) || /^(?:в|к|еще|нов\S+|од(?:ного|ну)|бюджет\S*)$/.test(token.key));
  const invites =
    /^приглас/.test(first.key) ||
    (/^(?:добавь|добавить|подключи|подключить)$/.test(first.key) && onlyPerson) ||
    (/^(?:поделись|поделиться|делиться)$/.test(first.key) && has(/^(?:бюджет|доступ)/)) ||
    (/^(?:дать|открой|открыть)$/.test(first.key) && has(/^доступ$/)) ||
    (/^доступ$/.test(first.key) && person) ||
    (/^(?:вести|веди)$/.test(first.key) && has(/^бюджет$/) && has(/^(?:вместе|вдвоем|с)$/));
  return invites ? command("invite") : null;
}

const PEOPLE =
  /^(?:(?:кто|у кого|с кем)(?: (?:я|мы|еще|есть|имеет|ведет|ведут|веду|ведем|входит|состоит|участвует|видит|видят|доступ|в|к|наш|общ\S+|эт\S+))* (?:бюджет\S*|доступ|участвует|записи|траты|расходы)|(?:какие |все |список )*(?:участник\S*|люди)(?: (?:в )?бюджет\S*)?)$/;

/** `кто ведёт бюджет`, `у кого есть доступ`, `участники бюджета`, and `удали жену из бюджета`: the button is there. */
function peopleCommand(words: readonly Token[]): CommandPhrase | null {
  const [first, ...rest] = words;
  const has = (pattern: RegExp) => rest.some(({ key }) => pattern.test(key));
  const removes =
    TAKE_BACK.test(first?.key ?? "") || /^(?:забери|забрать|закрой|закрыть|исключи)$/.test(first?.key ?? "");
  const isRemoval = removes && (has(/^доступ$/) || (has(PERSON) && has(/^бюджет/)));
  return isRemoval || PEOPLE.test(keysOf(words)) ? command("people") : null;
}

/** `когда зп`, `что нужно оплатить`, `сколько ещё платить в декабре`: what is due, not what has been paid. */
function dueCommand(words: readonly Token[], period: Period | null): CommandPhrase | null {
  if (words.some(({ key, kind }) => kind === "number" || (isPastVerb(key) && !/^остал/.test(key)))) return null;
  const first = words[0]?.key ?? "";
  const pays = words.some(({ key }) => /^(?:за|о|у)?плати(?:ть|м)?$/.test(key));
  if (first === "когда" || words.some(({ key }) => key === "ждать")) {
    const isDue = ({ key }: Token) =>
      INCOME_NOUNS.has(key) || /^(?:плат|оплат|аренд|кредит|ипотек|подпис|спис|спиш)/.test(key);
    return words.some(isDue) ? command("plans", period) : null;
  }
  const around = /^(?:сколько|осталось|еще|за|что|нужно|надо|должен|должна|должны|в|я|мы)$/;
  const isPlain = words.every(({ key }) => around.test(key) || /плати/.test(key));
  return pays && isPlain && /^(?:сколько|что|за)$/.test(first) ? command("plans", period) : null;
}

const REPORT = /^(?:итог[ои]?|итогам|отчет\S*|сводк\S+|статистик\S+)$/;

/** `итоги`, `октябрь`, `прошлая неделя`, `что сегодня`, `отчёт по расходам за 2025`: a report over what was said. */
function reportCommand(tokens: readonly Token[], setting: Setting): CommandPhrase | null {
  const said = tokens.filter(({ key, kind }) => kind !== "emoji" && !POLITE.has(key));
  const { period, rest } = timeIn(said, setting);
  const words = rest.filter(({ kind }) => kind !== "mark");
  const reports = words.some(({ key }) => REPORT.test(key));
  const isPlain = words.every(
    ({ key }) =>
      REPORT.test(key) || /^(?:всего|что)$/.test(key) || (reports && (isTotal(key) || /^(?:по|о|об|за)$/.test(key))),
  );
  if (!isPlain || (period === null && !reports)) return null;
  // A lone `5.11` is an amount, not a day.
  if (words.length === 0 && said.length === 1 && said[0]?.kind === "number") return null;
  const about = period ?? wholeMonth(partsOf(setting.today));
  return command(about.unit === "day" ? "today" : about.unit === "week" ? "week" : "month", about);
}

const FIND = /^(?:найди|найдите|найти|поиск|ищи|искать|поищи|find)$/;
const SHOW = /^покажи(?:те)?$/;

/** `найди кофе`, `найди все такси за октябрь`, `найди 990`, `покажи такси`. */
function searchIn(line: Line, verb: RegExp, setting: Setting): Reading | null {
  const place = line.tokens.findIndex(({ key }) => !/^(?:а|ну|пожалуйста|давай)$/.test(key));
  if (!verb.test(line.tokens[place]?.key ?? "")) return null;
  const said = line.tokens
    .slice(place + 1)
    .filter(({ kind }, index, all) => kind !== "mark" || (index > 0 && index < all.length - 1));
  // `найди траты больше 5000`.
  const asked = readQuestion({ ...line, tokens: said }, setting);
  if (asked?.type === "question" && asked.list !== undefined) return asked;
  const { period, rest } = timeIn(said, setting);
  const start = rest.findIndex(({ key }) => !(isTotal(key) || POLITE.has(key) || /^вс[еюё]$/.test(key)));
  const named = start === -1 ? [] : rest.slice(start);
  // `траты на такси`, `всё про кофе`.
  const led = start > 0 && /^(?:на|за|по|про|о|об|с|со)$/.test(named[0]?.key ?? "");
  const wanted = led ? named.slice(1) : named;
  // `покажи лимит на кафе` is answered with what is left of it.
  if (verb === SHOW && wanted.some(({ key }) => /^(?:лимит|бюджет)/.test(key))) return null;
  const [amount] = scanAmounts(wanted, setting.held);
  if (amount !== undefined && amount.start === 0 && amount.end === wanted.length) {
    const minor = Math.abs(minorOf(amount.value, amount.currency, undefined) ?? 0);
    const list = { by: "latest", from: minor, to: minor, currency: amount.currency } as const;
    return { type: "question", about: "moved", subject: null, period, list };
  }
  if (verb === SHOW && (wanted.length === 0 || wanted.length > 3)) return null;
  if (period !== null) {
    const { name, id } = subjectOf(wanted, setting, line.tag);
    const about = { type: "question", about: "moved", period, list: { by: "latest" } } as const;
    return { ...about, subject: name === "" ? null : name, ...(id === undefined ? {} : { categoryId: id }) };
  }
  return wanted.length === 0 && rest.length > 0 ? command("last") : command("find", null, joinTokens(wanted));
}

/** Said to the bot and not understood: `включи музыку` lacks no amount. */
const ORDER =
  /^(?:отключи|выключи|включи|поставь|проверь|посчитай|сравни|расскажи|объясни|отправь|пришли|скачай|смени|обнови|сбрось|очисти|запусти|скажи|подскажи|слушай|помоги|верни)$/;

function orderIn({ tokens }: Line, setting: Setting): Reading | null {
  const first = tokens.find(({ kind }) => kind === "word")?.key ?? "";
  const says = tokens.some(({ key }) => /^(?:лимит|бюджет)/.test(key));
  return ORDER.test(first) && !says && scanAmounts(tokens, setting.held).length === 0
    ? unclear("not_understood")
    : null;
}
