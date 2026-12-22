import { DEFAULT_TIME_ZONE } from "@mon22r/domain";

import { daysBetween } from "./days.js";
import { STARTER_ACCOUNTS } from "./onboarding.js";

/**
 * Everything the bot says. Chat messages are sent with Telegram's HTML parse mode: the strings in `text` are HTML,
 * and every function there escapes the values it is given unless the parameter is named `html`.
 * `toast` and `buttons` are plain text: Telegram does not format callback answers or button labels.
 * The voice is calm and short: no exclamation marks, no emoji; emphasis is bold for the amount or the title,
 * and `<code>` for anything meant to be copied.
 */

/** Escapes a value for Telegram's HTML parse mode. */
export function esc(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Lines named in one message. The rest are only counted. */
const MOST_LEFT = 10;
const STARTERS = STARTER_ACCOUNTS.map((name) => `«${name}»`).join(" и ");
const PROFILE_LINE = "<code>профиль имя | date=колонка | amount=колонка | description=колонка | currency=RSD</code>";

function step(index: number, title: string, body: string): string {
  return `Шаг ${index} из 3\n<b>${title}</b>\n${body}`;
}

const askCurrency = step(
  1,
  "Домашняя валюта",
  "В ней считается итог месяца. Выберите или напишите код, например <code>USD</code>.",
);

/** The command menu. The order is how often each is needed. */
export const commands = [
  { command: "today", description: "сегодня по записям" },
  { command: "week", description: "неделя" },
  { command: "month", description: "итоги месяца" },
  { command: "last", description: "последние записи, исправить любую" },
  { command: "undo", description: "отменить последнее" },
  { command: "repeat", description: "повторить последнюю запись" },
  { command: "find", description: "найти записи: /find кофе" },
  { command: "accounts", description: "счета и остатки" },
  { command: "limits", description: "лимиты по категориям" },
  { command: "plans", description: "ожидаемые доходы и регулярные платежи" },
  { command: "quick", description: "кнопки с частыми записями" },
  { command: "invite", description: "пригласить человека в общий бюджет" },
  { command: "people", description: "кто ведёт бюджет" },
  { command: "remind", description: "напоминания и сводка за неделю" },
  { command: "export", description: "выгрузить записи в CSV" },
  { command: "help", description: "как записывать" },
] as const;

/** What Telegram shows before the first message, and on the bot's profile. Plain text. */
export const botDescription =
  "Учёт расходов и доходов в чате. Напишите «кофе 350» или «вчера такси 1200 с карты» — запись готова. " +
  "Бюджет можно вести вместе с близкими: по приглашению.";
export const botShortDescription = "Учёт расходов и доходов в чате, для себя или вместе с близкими.";

const help = [
  "<b>Пишите, как говорите</b>",
  "<code>кофе 350</code>",
  "<code>потратил 1,2к на такси вчера</code>",
  "<code>продукты 2300 с карты, хлеб 90</code>",
  "Категория подбирается сама, свою можно указать так: <code>обед 900 #кафе</code>",
  "",
  "<b>Доход, возврат, перевод</b>",
  "<code>зарплата 180000</code>",
  "<code>вернули за кроссовки 5000</code>",
  "<code>с карты на наличные 5000</code>",
  "<code>обменял 500 евро на 58600 динар</code>",
  "",
  "<b>Исправить</b>",
  "Измените своё сообщение или ответьте на моё: <code>450</code>, <code>вчера</code>, <code>наличные</code>, <code>удали</code>",
  "Последнюю запись можно и без ответа: <code>нет, 450</code>, <code>удали</code>, а вернуть удалённую — <code>верни</code>",
  "",
  "<b>На каждый месяц</b>",
  "<code>жду зарплату 180000 5-го</code>",
  "<code>каждый месяц аренда 65000 1-го</code>",
  "<code>лимит на кафе 15000</code>",
  "",
  "<b>Остаток на счёте</b>",
  "<code>на карте 45200</code>",
  "",
  "<b>Спросить</b>",
  "<code>сколько ушло на кофе в октябре</code>",
  "",
  "<b>Команды</b>",
  ...commands
    .filter(({ command }) => command !== "help")
    .map(({ command, description }) => `/${command} — ${description}`),
  "",
  "Выписку из банка можно прислать файлом CSV.",
].join("\n");

/** How a message about a cancelled entry begins. */
export const UNDONE = "Запись отменена";
/** The same about several of them. */
export const UNDONE_ALL = "Записи отменены";

/** Of a long list that was cancelled, enough to recognise it by. */
const UNDONE_SHOWN = 20;

function ifItIsPurchase(sum: string): string {
  return `Если это отдельная покупка, напишите, на что: <code>подарок ${sum}</code>.`;
}

export const text = {
  start: `<b>mon22r</b> — учёт расходов и доходов в этом чате.\nСначала три коротких вопроса.\n\n${askCurrency}`,
  askCurrency,
  invalidCurrency: "Нужен код валюты из трёх букв, например <code>RSD</code> или <code>USD</code>.",
  askTimeZone: step(
    2,
    "Часовой пояс",
    `По нему делятся дни и месяцы. Оставьте ${DEFAULT_TIME_ZONE} или напишите свой, например <code>Europe/Moscow</code>.`,
  ),
  invalidTimeZone: `Не знаю такой часовой пояс. Напишите в виде <code>Europe/Moscow</code> или оставьте ${DEFAULT_TIME_ZONE}.`,
  askAccounts: step(
    3,
    "Счета",
    `Создать ${esc(STARTERS)} в домашней валюте и обычные категории трат? Названия можно изменить позже.`,
  ),
  needYesOrNo: "Ответьте «да», чтобы создать эти счета, или «нет».",
  accountsCreated: "<b>Готово.</b> Счета созданы, можно записывать.",
  accountsSkipped: "<b>Готово.</b> Счета добавляются в приложении или прямо здесь, когда понадобятся.",
  help,
  unparsed: "Не понял. Напишите, на что и сколько, например <code>кофе 350</code>. Все примеры — /help",
  unknownCommand: "Такой команды нет. Все команды — /help",
  failed: "Сбой, запись не сохранена. Отправьте её ещё раз.",
  doneUnconfirmed: "Сохранено, но подтверждение не отправилось. Проверьте через /last.",
  replayed: "Это сообщение уже обработано.",
  nothingToUndo: "Отменять нечего.",
  /** `отмена` right after an entry was removed or corrected may be about either. */
  undoWhat: {
    removed: "Запись уже отменена. Вернуть её — <code>верни</code>, удалить и предыдущую — <code>удали</code>.",
    corrected: "Отменить исправление — <code>верни</code>, удалить запись — <code>удали</code>.",
  },
  /** The same when there is no other entry. */
  undoneOnly: "Запись уже отменена. Вернуть её — <code>верни</code>.",
  restored: "Запись вернул.",
  /** `html` holds entry lines that are already escaped. */
  restoredAll: (html: readonly string[]) => ["Записи вернул.", ...html].join("\n"),
  correctionUndone: "Вернул как было.",
  nothingToRestore: "Возвращать нечего. Отправьте запись ещё раз, например <code>кофе 350</code>.",
  notRestored: "Вернуть не получилось. Отправьте запись ещё раз.",
  alreadyUndone: "Уже отменено.",
  noEntry: "По этому сообщению записи нет: она отменена или не была сделана.",
  /** `names` come from `settingNames`. */
  settingsUndone: (names: readonly string[]) => `Отменено: ${esc(names.join(", "))}.`,
  settingsKept: (names: readonly string[]) => `Не отменено, потому что с тех пор изменилось: ${esc(names.join(", "))}.`,
  /** A reply `35000` to `Лимит «Еда» — 30 000`. */
  settingByText: (source: string) => `Чтобы изменить, исправьте сообщение «${esc(source)}» или отправьте новое.`,
  settingsStay: (sources: readonly string[]) =>
    `Осталось в силе: ${sources.map((source) => `«${esc(source)}»`).join(", ")}. Убрать можно в приложении.`,
  denied: "Это личный бюджет. Чтобы вести его вместе, попросите у владельца приглашение.",
  editTooOld: "Эта запись сделана до обновления, правка сообщения её не меняет. Найдите её через /last.",
  editUnread: "Правку не понял, запись осталась прежней.",
  entryStays: "Запись осталась прежней.",
  /** Under a question about a line of a changed message. */
  staysUntilAnswered: "Пока не ответите, запись останется прежней.",
  leftAsIs: "Хорошо, оставил запись как была.",
  /** Lines of a list the person has not come back to. */
  leftUnwritten: (sources: readonly string[]) => {
    const more = sources.length > MOST_LEFT ? ` и ещё ${sources.length - MOST_LEFT}` : "";
    const named = sources.slice(0, MOST_LEFT).map((source) => `«${esc(source)}»`);
    return `Осталось незаписанным: ${named.join(", ")}${more}.`;
  },
  severalAtOnce: "Здесь несколько записей, а исправить так можно одну. Остальные отправьте отдельным сообщением.",
  /** `html` is an entry line that is already escaped. */
  lineStays: (source: string, html: string) => `Не понял «${esc(source)}», запись осталась прежней:\n${html}`,
  /** `html` holds entry lines that are already escaped. */
  editHeld: (html: readonly string[]) => `Часть правки не понял, поэтому не отменил:\n${html.join("\n")}`,
  otherLedger: "Эта запись из другого бюджета. Изменить её можно там.",
  notAboutEntry: "Это сообщение не об одной записи. Ответьте на подтверждение нужной или найдите её через /last.",
  paymentCurrency: (currency: string) =>
    `Этот платёж в ${esc(currency)}. Ответьте суммой в ${esc(currency)} или запишите отдельно.`,
  amountIn: (currency: string) => `Нужна сумма в ${esc(currency)}.`,
  notPaidYet: "Хорошо. Когда заплатите, нажмите «Оплачено» или ответьте «да» на то сообщение.",
  notReceivedYet: "Хорошо. Когда деньги придут, нажмите «Пришло» или ответьте «да» на то сообщение.",
  dueHint: "Ответьте «да» или напишите, сколько и когда, например <code>67000 вчера</code>.",
  dueAccount: (name: string) =>
    `«${esc(name)}» подходит к нескольким счетам. Ответьте на то сообщение ещё раз, с полным названием счёта.`,
  askAccountAgain: "Такого счёта не нашёл. Нажмите нужный под вопросом или напишите его название.",
  questionDropped: "Хорошо, это не записываю.",
  unsupported: "Понимаю текст вроде <code>кофе 350</code> и выписки в CSV. Все примеры — /help",
  voice: "Голосовые не разбираю. Можно надиктовать текст кнопкой микрофона на клавиатуре.",
  hello: "Здравствуйте. Напишите, на что и сколько потратили, например <code>кофе 350</code>.",
  thanks: "Пожалуйста.",
  moods: {
    bye: "До встречи. Записать можно в любой момент, например <code>вчера кофе 350</code>.",
    praise: "Спасибо.",
    agreed: "Хорошо.",
    no_spending: "Хорошо, записывать нечего.",
  },
  futureDate:
    "Этот день ещё не наступил, поэтому не записал. Если это было в прошлом году, добавьте год. Трату отправьте, когда заплатите. Доход можно ждать: <code>жду зарплату 180000 5-го</code>.",
  notYet:
    "Это ещё впереди, поэтому не записал. Когда заплатите, напишите, например, <code>интернет 2500</code>. Чтобы я напоминал каждый месяц: <code>интернет 2500 каждый месяц 15 числа</code>.",
  twoDays:
    "У плана и платежа один день. Напишите каждый отдельно, например <code>аванс 50000 каждый месяц 10 числа</code>.",
  oneReminder: "Напомнить один раз не умею, только каждый месяц: <code>интернет 2500 каждый месяц 15 числа</code>.",
  otherRhythm:
    "Напоминаю только раз в месяц: <code>репетитор 2500 каждый месяц 15 числа</code>. Когда заплатите, просто напишите <code>репетитор 2500</code>.",
  spendingPlan:
    "Планы трат не веду. На категорию можно поставить лимит: <code>лимит кафе 10000</code>. О платеже могу напоминать: <code>интернет 2500 каждый месяц 15 числа</code>.",
  limitOfWhat: "Лимит ставится на одну категорию: <code>лимит кафе 10000</code>.",
  owed: "Долги не веду. Напишите, когда деньги перейдут: <code>дал Коле в долг 2000</code>, <code>Коля вернул 2000</code>.",
  noSuchDay: "Такого дня нет в календаре.",
  totalDiffers: "Это итог, и он не сходится с суммой записей. Проверьте, всё ли на месте.",
  totalUnknown:
    "Это итог, поэтому не записал. Сверить его не с чем: не у всех записей есть цена в этой же валюте. Проверьте, всё ли на месте.",
  total: "Это ровно сумма остальных записей. Если покупка отдельная, отправьте её одну.",
  notPaid:
    "Скидка, бонусы и сдача — не траты, поэтому не записал. Если в записях нет того, что вы заплатили, напишите это: <code>кофе 350</code>.",
  paidByOther:
    "Заплатил другой человек, с ваших счетов ничего не ушло, поэтому не записал. Когда вернёте деньги, напишите, например, <code>вернул Пете 900</code>.",
  eitherWay:
    "Непонятно, пришли эти деньги или ушли, поэтому не записал. Напишите, например, <code>получил алименты 15000</code> или <code>заплатил алименты 15000</code>.",
  partOfEntry:
    "Это часть уже названной суммы, поэтому не записал. Отдельную покупку отправьте без этих слов, например <code>вино 900</code>.",
  newCategoryHow:
    "Категория появится вместе с первой записью: добавьте к ней тег, например <code>обед 900 #дети</code>. " +
    "Без записи — в приложении, на вкладке «Настройки».",
  newAccountHow: "Счёт добавляется в приложении, на вкладке «Счета».",
  noAmount: "Не хватает суммы. Напишите всё вместе, например <code>снял 5000</code>.",
  badAmount: "Не разобрал сумму. Напишите всё ещё раз с одним числом без пробелов, например <code>кофе 350</code>.",
  severalPrices:
    "Здесь несколько сумм, а куда какая, непонятно. Разделите покупки запятыми или строками, например <code>хлеб 90, молоко 150</code>.",
  /** A total sent after the entries it counts. */
  recounted: (sum: string) => `Это ровно сумма уже записанного, поэтому не записал. ${ifItIsPurchase(sum)}`,
  /** `html` is what is written already. */
  recountDiffers: (html: string, sum: string) =>
    `Это похоже на итог, поэтому не записал. По записям выходит <b>${html}</b>. ${ifItIsPurchase(sum)}`,
  badExchange:
    "Не понял обмен. Напишите, сколько отдали и сколько получили: <code>обменял 100 евро на 11700 динар</code>.",
  badBalance:
    "Не понял, какой сейчас остаток. Напишите, сколько на счёте, например <code>остаток карта 12000</code>. Долг пишите с минусом.",
  badCurrency: "Не знаю такую валюту. Подойдёт код из трёх букв, например <code>eur</code>.",
  findWhat: "Напишите, что искать: <code>/find кофе</code>",
  repeatGone: "Повторить нечего: записи нет или её счёт закрыт.",
  repeatWhat: (query: string) =>
    `Не нашёл запись «${esc(query)}», повторять нечего. Напишите её целиком, например <code>кофе 350</code>.`,
  /** Above the list of the latest entries, when the latest one is not what was asked to be removed. */
  undoOther: "Последняя запись другая, поэтому ничего не удалил. Откройте нужную кнопкой с номером.",
  appMissing: "Адрес приложения не настроен.",
  editHint: "Сумму, описание или день можно исправить ответом на это сообщение.",
  /** A reply to an entry that could not be applied. */
  replyUnclear:
    "Не понял, что исправить. Ответьте, например, <code>450</code>, <code>вчера</code>, <code>наличные</code>, <code>категория кафе</code> или <code>удали</code>.",
  /** `line` is what to send to write the money that came back. */
  returned: (line: string) =>
    `Если деньги вернулись, запишите возврат отдельно: <code>${esc(line)}</code>. Если запись не нужна, ответьте <code>удали</code>.`,
  whichCategory: (name: string | undefined) =>
    `${name === undefined ? "" : `Не нашёл одну категорию для «${esc(name)}». `}Назовите категорию, например <code>категория кафе</code>.`,
  sumNeeded: "Не могу посчитать новую сумму. Напишите её целиком, например <code>450</code>.",
  /** A correction that is no reply, when it is not clear which entry it is about. */
  whichEntry:
    "Не понял, какую запись исправить. Ответьте на неё, например <code>450</code>, <code>вчера</code> или <code>удали</code>. Найти запись — /last",
  /** The same after a message with several entries. */
  whichOfSeveral:
    "Не понял, какую запись исправить: в сообщении их несколько. Откройте нужную кнопкой с номером и ответьте на неё. Или нажмите «Отменить всё» и отправьте сообщение заново, например со словами <code>всё вчера</code>.",
  newOrChange: (line: string) =>
    `Если это новая запись, отправьте <code>${esc(line)}</code>. Если исправление, ответьте на нужную запись. Найти её — /last`,
  notAnEntry: "Здесь несколько записей. Откройте нужную кнопкой с номером и ответьте на неё.",
  quickEmpty: "Пока нечего предложить: кнопки появятся, когда записи начнут повторяться.",
  quickOn: "Частые записи — на кнопках под полем ввода. Убрать: <code>/quick off</code>",
  quickOff: "Кнопки убраны. Вернуть: /quick",
  exportEmpty: "Записей пока нет, выгружать нечего.",

  inviteOwnerOnly: "Приглашает владелец бюджета.",
  inviteFull: "В бюджете уже максимум людей. Чтобы пригласить нового, уберите кого-нибудь: /people",
  inviteGone: "Приглашение не действует: оно одноразовое и живёт три дня. Попросите новое.",
  inviteOwn: "Это ваше приглашение. Отправьте ссылку тому, с кем хотите вести бюджет.",
  inviteAlready: "Вы уже ведёте этот бюджет. Просто пишите записи сюда.",
  inviteBusy: "Вы уже ведёте общий бюджет с другими людьми. Сначала выйдите из него: /people",
  inviteDeclined: "Хорошо, ничего не изменилось. Передумаете — откройте ссылку ещё раз.",
  inviteRevoked: "Приглашение отозвано, ссылка больше не работает.",
  inviteNotRevoked: "Отзывать уже нечего: ссылкой воспользовались или она отозвана раньше. Кто ведёт бюджет — /people",
  inviteHasMembers: "В вашем бюджете есть другие люди. Чтобы перейти в чужой, сначала уберите их: /people",
  left: "Вы вышли из общего бюджета. Ваши записи остались в нём.",
  ledgerClosed: "Общий бюджет закрыт: у его владельца больше нет доступа. Выйдите из него, чтобы вести свой.",
  setupFirst: "Сначала закончим настройку: /start",
  monthEmpty: "В этом месяце записей нет.",

  needCsv: "Читаю только выписки в формате CSV.",
  fileTooBig: "Файл слишком большой.",
  fileUnreadable: "Не смог прочитать файл.",
  fileFirst: "Сначала пришлите файл выписки.",
  columnsMissing: "В файле нет такой колонки. Проверьте названия.",
  profileSaved: "Профиль сохранён. Пришлите файл ещё раз.",
  profileBad: `Нужна строка такого вида:\n${PROFILE_LINE}`,
  importEmpty: "В файле нет строк.",
  mixedCurrency: "В файле несколько валют. Пришлите выписку по одному счёту.",
  accountChoice: "На какой счёт записать?",
  nothingNew: "Новых строк нет, записывать нечего.",
  importCancelled: "Выписка не записана.",

  /** Plain: sent by the backup job without a parse mode. */
  backupFailed: "Резервная копия не удалась. Подробности в журнале сервера.",
  backupCaption: (transactions: number) => `Резервная копия, операций: ${transactions}.`,

  currencyChosen: (currency: string) => `Домашняя валюта — <b>${esc(currency)}</b>`,
  timeZoneChosen: (timeZone: string) => `Часовой пояс — <b>${esc(timeZone)}</b>`,
  accountsChosen: (created: boolean) => `Стартовые счета — <b>${created ? "созданы" : "не нужны"}</b>`,
  /** `html` is an entry line that is already escaped. */
  undone: (html: string) => `${UNDONE}\n<s>${html}</s>`,
  /** `html` holds entry lines that are already escaped. */
  undoneAll: (html: readonly string[]) =>
    [
      html.length === 1 ? UNDONE : UNDONE_ALL,
      ...html.slice(0, UNDONE_SHOWN).map((line) => `<s>${line}</s>`),
      ...(html.length > UNDONE_SHOWN ? [text.andMore(html.length - UNDONE_SHOWN)] : []),
    ].join("\n"),
  askAmount: (note: string) => `<b>${esc(note)}</b> — сколько?`,
  askPrice: (words: string) => `<b>${esc(words)}</b> — сколько отдали?`,
  /** Above a question asked again, when the answer said the day or the account: `вчера`, `Наличные`. */
  noted: (parts: readonly string[]) => `Понял: ${esc(parts.join(", "))}.`,
  askArrival: (from: string, to: string, currency: string) =>
    `«${esc(from)}» и «${esc(to)}» в разных валютах. Сколько пришло в ${esc(currency)}?`,
  answerAlone: "Ответьте одним числом. Остальное напишите отдельным сообщением.",
  notRate: "Нужна сумма, а не курс.",
  askAccount: (name: string) => `«${esc(name)}» подходит к нескольким счетам. Какой из них?`,
  askNewAccount: (name: string) => `Нет счёта «${esc(name)}». Какой взять?`,
  askWhich: { source: "С какого счёта?", destination: "На какой счёт?", entry: "Какой счёт?" },
  sameAccount: (name: string) => `Перевод со счёта «${esc(name)}» на него же. Укажите другой счёт.`,
  askOtherAccount: (name: string) => `«${esc(name)}» и так отдаёт деньги. На какой счёт перевести?`,
  askSource: (name: string) => `С какого счёта перевести на «${esc(name)}»?`,
  askNewCurrency: (currency: string) => `Нет счёта в ${esc(currency)}. Создать?`,
  amountNeeded: (name: string, currency: string) =>
    `Счёт «${esc(name)}» в ${esc(currency)}. Сколько это в ${esc(currency)}?`,
  settled: (name: string, month: number) => `Платёж «${esc(name)}» за ${monthName(month)} отмечен.`,
  /** Payments and plans are stopped in the app only. */
  planStays: (name: string, isPayment: boolean) =>
    isPayment
      ? `Платёж «${esc(name)}» можно остановить в приложении: «Настройки» → «Регулярные платежи».`
      : `Ожидаемый доход «${esc(name)}» можно убрать в приложении: «Настройки» → «Ожидаемые доходы».`,
  newPrice: (name: string, amount: string, day: number) =>
    `«${esc(name)}» повторяется каждый месяц. Чтобы сменить сумму, напишите <code>${esc(`${name} ${amount} каждый месяц ${day} числа`)}</code>. Если деньги уже перешли — <code>${esc(`${name} ${amount}`)}</code>.`,
  plansStay: "Регулярные платежи и ожидаемые доходы можно остановить в приложении, раздел «Настройки».",
  noSuchPlan: (name: string) => `Платежа или ожидаемого дохода «${esc(name)}» нет. Все — /plans`,
  /** `when` comes from `whenMonthlyLabel`. */
  regularSaved: (amount: string, name: string, when: string) =>
    `<b>Регулярный платёж «${esc(name)}»</b>\n${esc(amount)} · ${esc(when)}\nВ этот день спрошу, оплачен ли он. Все платежи — /plans`,
  limitSaved: (category: string, amount: string) =>
    `<b>Лимит «${esc(category)}»</b>\n${esc(amount)} в месяц. Сколько осталось — /limits`,
  limitRemoved: (category: string) => `Лимит «${esc(category)}» снят.`,
  balanceSaved: (account: string, amount: string) =>
    `<b>${esc(account)}</b> — ${esc(amount)}\nДальше остаток меняется вместе с записями. Все счета — /accounts`,
  written: (count: number) => `<b>Записано: ${count}</b>`,
  /** Stands above the reason why it is not written. */
  quoted: (source: string) => `«${esc(source)}»`,
  /** One piece of a longer message that did not become an entry. */
  notWritten: (source: string) => `Не понял: «${esc(source)}»`,

  joined: (owner: string) =>
    `<b>Готово.</b> Вы ведёте бюджет вместе${owner.length === 0 ? "" : `: ${esc(owner)} и вы`}. Записи, счета и категории общие.\n\nПопробуйте: <code>кофе 350</code>. Все примеры — /help`,
  joinedNotice: (name: string) => `<b>${esc(name)}</b> теперь ведёт бюджет вместе с вами.`,
  leftNotice: (name: string) => `<b>${esc(name)}</b> больше не ведёт этот бюджет. Записи остались.`,
  removedMember: (name: string) =>
    `<b>${esc(name)}</b> больше не ведёт бюджет. Записи остались, а неиспользованные приглашения отозваны.`,
  /** To the person who was removed. */
  removedNotice: "Владелец закрыл вам доступ к общему бюджету.",
  sharedStatement: (name: string, count: number, account: string) =>
    `<b>${esc(name)}</b> · выписка на счёт ${esc(account)}\nНовых записей: ${count}`,
  /** `when` is the month, for example `в ноябре 2026`. */
  skippedPayment: (name: string, when: string) => `Платёж «${esc(name)}» пропущен ${when}.`,
  app: "Все записи, счета и планы — в приложении.",
  corrected: "Исправлено.",
  /** For a correction that was no reply. `html` is the entry as it was, already escaped. */
  correctedFrom: (html: string) => `Исправлено. Было: ${html}`,
  newCategory: (name: string) => `Новая категория «${esc(name)}».`,
  /** `names` are the categories that the spending goes to. */
  severalCategories: (name: string, names: readonly string[]) =>
    `Категории «${esc(name)}» нет, такие расходы идут в ${names.map((item) => `«${esc(item)}»`).join(", ")}.\n` +
    `Лимит ставится на одну категорию: ${limitExample(names[0] ?? name)}`,
  noAccount: (currency: string) => `Нет счёта в ${esc(currency)}. Добавьте его в приложении, на вкладке «Счета».`,
  noSuchAccount: (name: string) => `Нет счёта «${esc(name)}».`,
  noSuchCategory: "Такой категории нет.",
  otherCurrency: "Счёт в другой валюте. Напишите сумму и счёт вместе.",
  newAccountName: (currency: string) => `Счёт ${currency}`,
  /** Stands in for a person whose name Telegram did not tell. */
  somebody: "Участник",
  /** Above a screen, when what was written after its command says nothing. */
  argumentUnread: (argument: string) => `«${esc(argument)}» не понял.`,
  timeUnread: (argument: string) => `«${esc(argument)}» не понял. Время пишется так: <code>/remind 21:00</code>`,
  andMore: (count: number) => `и ещё ${count}`,
  currencyMismatch: (name: string, accountCurrency: string, amountCurrency: string) =>
    `Счёт «${esc(name)}» в ${esc(accountCurrency)}, а сумма в ${esc(amountCurrency)}.`,
  importCounts: (counts: { readonly new: number; readonly duplicate: number; readonly skipped: number }) =>
    `Новых ${counts.new} · уже есть ${counts.duplicate} · пропущено ${counts.skipped}`,
  importTitle: "<b>Выписка</b>",
  /** The preview of a statement that has an account: what it is, where it goes, and what is in it. */
  importPreview: (
    counts: { readonly new: number; readonly duplicate: number; readonly skipped: number },
    accountName: string,
  ) => `${text.importTitle} · ${esc(accountName)}\n${text.importCounts(counts)}`,
  importDone: (count: number, accountName: string) =>
    `<b>Выписка записана</b> · ${esc(accountName)}\nНовых записей: ${count}. Категории можно расставить в приложении.`,
  mappingNeeded: (headers: readonly string[]) =>
    `<b>Незнакомый формат выписки</b>\nКолонки: ${esc(headers.join(", "))}\n\nОпишите его один раз, одной строкой:\n${PROFILE_LINE}`,
  /** `when` says the day and how often, for example `каждый месяц 5-го числа · с ноября 2026`. */
  planSaved: (amount: string, name: string, when: string) =>
    `<b>План «${esc(name)}»</b> сохранён\n${esc(amount)} · ${esc(when)}`,
} as const;

/** What a limit, a plan, a regular payment and a balance are called in a sentence. Plain text. */
export const settingNames = {
  limit: (category: string) => `лимит «${category}»`,
  plan: (name: string) => `план «${name}»`,
  regular: (name: string) => `платёж «${name}»`,
  balance: (account: string) => `остаток «${account}»`,
} as const;

/** Short answers to a button press. Plain text. */
export const toast = {
  failedAction: "Сбой. Проверьте запись в приложении.",
  tooLate: "Отменить уже нельзя. Измените в приложении.",
  nothingChanged: "Так было и раньше, отменять нечего.",
  alreadyUndone: "Уже отменено.",
  denied: "Нет доступа.",
  closed: "Засчитано в план.",
  counted: "Засчитано в платёж.",
  alreadyClosed: "Уже засчитано.",
  importGone: "Эта выписка уже записана или отменена.",
  movedTo: (name: string) => `Перенесено: ${name}`,
  repeated: "Записано ещё раз.",
  questionGone: "Вопрос устарел. Напишите запись целиком.",
  notChanged: "Так изменить нельзя.",
  skipped: "Пропущено.",
  paymentGone: "Этого платежа больше нет.",
  planGone: "Этого плана больше нет.",
  categoryGone: "Этой категории больше нет.",
  accountClosed: "Этот счёт закрыт.",
  otherLedger: "Эта запись из другого бюджета.",
  alreadyRecorded: "Уже записано.",
  ownerOnly: "Это может только владелец.",
  alreadyRemoved: "Уже не в бюджете.",
  noAccount: (currency: string) => `Нет счёта в ${currency}.`,
  saved: "Сохранено.",
} as const;

/** Button labels. Plain text. */
export const buttons = {
  undo: "Отменить",
  undoAll: "Отменить всё",
  edit: "Изменить",
  done: "Готово",
  repeat: "Повторить",
  toExpense: "Это расход",
  toIncome: "Это доход",
  toRefund: "Это возврат",
  leave: "Выйти",
  createAccounts: "Создать счета",
  skipAccounts: "Не надо",
  keepTimeZone: `Оставить ${DEFAULT_TIME_ZONE}`,
  commit: "Записать",
  cancel: "Не записывать",
  app: "Открыть mon22r",
} as const;

/** Days an entry can be moved to with one press, by how many days back. */
export const DAY_BUTTONS = ["Сегодня", "Вчера", "Позавчера"] as const;

export function createAccountLabel(name: string, currency: string): string {
  return `Создать «${name}» · ${currency}`;
}

/** The button that counts an income toward an expected one. */
export function closePlanLabel(name: string): string {
  return `Засчитать в план «${name}»`;
}

/** The button that counts an expense toward a regular payment. */
export function countPaymentLabel(name: string): string {
  return `Засчитать в платёж «${name}»`;
}

/** Currencies offered as buttons in setup; any other ISO code can be typed. */
export const CURRENCY_CHOICES = ["EUR", "RSD", "RUB", "GBP"] as const;

const MONTHS = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
] as const;

const MONTHS_GENITIVE = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
] as const;

const MONTHS_PREPOSITIONAL = [
  "январе",
  "феврале",
  "марте",
  "апреле",
  "мае",
  "июне",
  "июле",
  "августе",
  "сентябре",
  "октябре",
  "ноябре",
  "декабре",
] as const;

export function monthLabel(year: number, month: number): string {
  const name = MONTHS[month - 1] ?? String(month);
  return `${name} ${year}`;
}

/** `2026, 11` -> `с ноября 2026`. */
export function sinceMonthLabel(year: number, month: number): string {
  const name = MONTHS_GENITIVE[month - 1] ?? String(month);
  return `с ${name} ${year}`;
}

/** `2026, 11` -> `в ноябре 2026`. */
export function monthOnceLabel(year: number, month: number): string {
  const name = MONTHS_PREPOSITIONAL[month - 1] ?? String(month);
  return `в ${name} ${year}`;
}

type DueDay = { readonly dayOfMonth: number; readonly year: number; readonly month: number };

/** `каждый месяц 5-го числа · с ноября 2026` */
export function whenMonthlyLabel({ dayOfMonth, year, month }: DueDay): string {
  return `каждый месяц ${dayOfMonth}-го числа · ${sinceMonthLabel(year, month)}`;
}

/** `5-го числа · в ноябре 2026` */
export function onceOnLabel({ dayOfMonth, year, month }: DueDay): string {
  return `${dayOfMonth}-го числа · ${monthOnceLabel(year, month)}`;
}

/** How a day is called next to an entry. Null for today, which goes without saying. */
export function whenLabel(day: string, today: string): string | null {
  if (day === today) return null;
  const back = daysBetween(day, today);
  if (back === 1) return "вчера";
  if (back === 2) return "позавчера";
  return day.slice(0, 4) === today.slice(0, 4) ? dayLabel(day) : `${dayLabel(day)} ${day.slice(0, 4)}`;
}

/** `2026-11-11` -> `11 ноября`. */
export function dayLabel(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  const month = match?.[2] === undefined ? undefined : MONTHS_GENITIVE[Number(match[2]) - 1];
  if (match?.[3] === undefined || month === undefined) return isoDate;
  return `${Number(match[3])} ${month}`;
}

// Screens

const WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"] as const;

/** `1 запись`, `2 записи`, `5 записей`: the word takes the form the number asks for. */
export function counted(count: number, one: string, few: string, many: string): string {
  const tens = Math.abs(count) % 100;
  const units = tens % 10;
  if (units === 1 && tens !== 11) return `${count} ${one}`;
  if (units >= 2 && units <= 4 && (tens < 12 || tens > 14)) return `${count} ${few}`;
  return `${count} ${many}`;
}

export function entryCount(count: number): string {
  return counted(count, "запись", "записи", "записей");
}

/** `10` -> `октябрь`. */
export function monthName(month: number): string {
  return MONTHS[month - 1] ?? String(month);
}

/** `10` -> `в октябре`. */
export function inMonthLabel(month: number): string {
  return `в ${MONTHS_PREPOSITIONAL[month - 1] ?? month}`;
}

/** `0` is Monday. */
export function weekdayLabel(index: number): string {
  return WEEKDAYS[index] ?? "";
}

/** A name inside an example, the way people type it. A long one arrives cut, and its beginning is enough. */
function typed(name: string): string {
  return esc(name.replace(/…$/u, "").toLowerCase());
}

function limitExample(categoryName: string): string {
  return `<code>лимит ${typed(categoryName)} 30000</code>`;
}

const HOW_TO_ADD = "Напишите, что и сколько: <code>кофе 350</code>";

/** Texts of the screens and the reminders. HTML under the same rule as `text`. */
export const screens = {
  today: "сегодня",
  yesterday: "вчера",
  thisWeek: "Эта неделя",
  lastWeek: "Прошлая неделя",
  onThisWeek: "на этой неделе",
  onLastWeek: "на прошлой неделе",
  during: (range: string) => `за ${range}`,
  inYear: (year: number) => `в ${year} году`,

  more: (count: number) => `и ещё ${count}`,
  none: "—",
  expenses: (html: string) => `расходы ${html}`,
  incomes: (html: string) => `доходы ${html}`,
  total: "Всего",
  totalSpent: "Всего расходов",
  monthResult: "Итог",
  estimate: (label: string, html: string, asOf: string | null) =>
    `${label} ≈ <b>${html}</b>${asOf === null ? "" : ` по курсу на ${dayLabel(asOf)}`}`,
  unnamedCategory: "категория",
  unnamedAccount: "счёт",
  noCategory: "без категории",
  refund: "возврат",
  ownerRole: "владелец",
  memberRole: "участник",

  howToAdd: HOW_TO_ADD,
  noEntriesYet: `Записей пока нет. ${HOW_TO_ADD}`,
  noEntries: "Записей нет.",
  /** `example` is a line that adds an entry to the period on the screen. */
  howToAddThen: (example: string) => `Добавить задним числом: <code>${esc(example)}</code>`,
  howToAddIncome: "Доход записывается так: <code>зарплата 180000</code>",
  howToAddRefund: "Возврат записывается так: <code>вернули за кроссовки 5000</code>",
  datedExample: (date: string) => `${date} такси 1200`,

  sameAs: (than: string) => `столько же, сколько ${than}`,
  nearlySameAs: (than: string) => `почти столько же, сколько ${than}`,
  lessThan: (percent: number, than: string) => `на ${percent}% меньше, чем ${than}`,
  moreThan: (percent: number, than: string) => `на ${percent}% больше, чем ${than}`,
  byThisDay: (when: string) => `${when} к этому дню`,
  weekEarlier: "неделей раньше",
  /** `currency` is null when the month has only one. */
  spendingCompared: (compared: string, currency: string | null) =>
    `Расходы ${currency === null ? "" : `в ${esc(currency)} `}${compared}`,

  limitsTitle: "Лимиты",
  dueTitle: "Осталось в этом месяце",
  peopleTitle: "Кто сколько потратил",

  lastTitle: "Последние записи",
  findAsk: "Что найти? Напишите, например, <code>найди кофе</code>",
  findNothing: (query: string) => `Записей с такой заметкой или категорией нет: «${esc(query)}».`,
  tryOneWord: "Попробуйте одно слово, например <code>найди такси</code>",
  findNewest: (count: number) => `Показаны последние ${count}.`,
  findFirst: (count: number) => `Показаны первые ${count}.`,
  quoted: (name: string) => `«${esc(name)}»`,

  // Answers. A sentence is put together as subject, account, period, verb and sum.
  onSubject: (subject: string) => `на «${esc(subject)}»`,
  onCategory: (name: string) => `на категорию «${esc(name)}»`,
  aboutSubject: (subject: string) => `по «${esc(subject)}»`,
  aboutCategory: (name: string) => `по категории «${esc(name)}»`,
  fromAccount: (name: string) => `со счёта «${esc(name)}»`,
  toAccount: (name: string) => `на счёт «${esc(name)}»`,
  spent: "ушло",
  received: "пришло",
  returned: "вернули",
  noExpenses: "расходов нет.",
  noIncomes: "доходов нет.",
  noReturns: "возвратов нет.",
  and: " и ",
  perDay: (html: string) => `В среднем за день ${html}`,
  /** `html` is an entry line that is already escaped. */
  latestMatch: (html: string) => `Последняя такая запись: ${html}`,
  tryFinding: (subject: string) => `Поискать среди всех записей: <code>найди ${esc(subject)}</code>`,

  // Lists of entries. The heading is put together as what, about what, amount and period.
  listed: {
    latest: { spent: "расходы", received: "доходы", returned: "возвраты", moved: "записи" },
    /** When only some were asked for. */
    newest: {
      spent: "последние расходы",
      received: "последние доходы",
      returned: "последние возвраты",
      moved: "последние записи",
    },
    largest: {
      spent: "самые крупные расходы",
      received: "самые крупные доходы",
      returned: "самые крупные возвраты",
      moved: "самые крупные записи",
    },
    smallest: {
      spent: "самые мелкие расходы",
      received: "самые мелкие доходы",
      returned: "самые мелкие возвраты",
      moved: "самые мелкие записи",
    },
    category: { spent: "расходы по категориям", received: "доходы по категориям" },
  },
  exactly: (html: string) => `на ${html}`,
  above: (html: string) => `больше ${html}`,
  below: (html: string) => `меньше ${html}`,
  atLeast: (html: string) => `от ${html}`,
  atMost: (html: string) => `до ${html}`,
  notFound: (html: string) => `${html}: не нашлось.`,
  sameAmount: "Записи с такой суммой:",
  notCompared: "Часть записей в других валютах не сравнил: для них нет курса.",
  tryList: "Можно спросить иначе, например <code>траты больше 5000 за октябрь</code>. Последние записи — /last",
  /** For a question that already named an amount or a period. */
  seeLatest: "Последние записи — /last",
  /** `names` are plain. */
  unusedCategories: (names: readonly string[]) => `Без расходов: ${esc(names.join(", "))}`,

  balancesUnknown: "Остатки на счетах ещё не указаны.",
  nowThereIs: (html: string) => `Сейчас ${html}`,
  /** Under a sum that leaves some accounts out. */
  partOfBalances: "Это без счетов, где остаток не указан.",
  accountHolds: (name: string, html: string | null) =>
    `«${esc(name)}»: ${html === null ? "остаток не указан" : `сейчас <b>${html}</b>`}`,
  noSuchAccount: (name: string) => `Счёта «${esc(name)}» нет.`,
  /** `example` is a category that is there. */
  noSuchLimit: (name: string, example = name) =>
    `Лимита на «${esc(name)}» нет.\nПоставить на месяц: ${limitExample(example)}`,

  accountsTitle: "Счета",
  accountsEmpty: "Счетов пока нет. Добавьте их в приложении, на вкладке «Счета».",
  balanceUnknown: "остаток не указан",
  usualAccount: "основной",
  currencyTotal: (html: string) => `всего ${html}`,
  balanceHint: (accountName: string) =>
    `Чтобы указать остаток, напишите, сколько сейчас на счёте: <code>остаток ${typed(accountName)} 12000</code>`,

  limitsOf: (month: string) => `Лимиты на ${month}`,
  limitsEmpty: (categoryName: string) =>
    `Лимитов пока нет. Лимит на месяц для категории ставится так: ${limitExample(categoryName)}`,
  /** `left` has no currency: it follows once, after the whole. */
  limitLeft: (name: string, left: string, whole: string) => `${esc(name)}: осталось ${left} из ${whole}`,
  limitOver: (name: string, over: string) => `${esc(name)}: лимит превышен на ${over}`,
  limitUsed: (bar: string, spent: string) => `${bar} потрачено ${spent}`,

  plansOf: (month: string) => `Планы на ${month}`,
  plansEmpty:
    "Планов на этот месяц нет. Напишите, например, <code>аренда 45000 каждый месяц 5 числа</code>, и в этот день придёт напоминание.",
  leftToPay: (html: string) => `Осталось оплатить ${html}`,
  paid: "оплачено",
  notPaid: "не оплачено",
  arrived: "пришло",
  arrivedPartly: (amount: string) => `пришло ${amount}`,
  notArrived: "ещё не пришло",
  skipped: "пропущено",
  ahead: "впереди",

  ledgerTitle: "Общий бюджет",
  you: "вы",
  joinedOn: (day: string) => `с ${day}`,
  aloneHere: (places: number) =>
    `Сейчас записи видите только вы.\nМожно пригласить ещё ${counted(places, "человека", "человек", "человек")}: они увидят весь бюджет и смогут добавлять свои записи.`,
  ledgerFull: "Свободных мест больше нет.",
  inviteTitle: (ledgerName: string) =>
    ledgerName === "" ? "Приглашение в общий бюджет" : `Приглашение в общий бюджет «${esc(ledgerName)}»`,
  invite: (until: string) =>
    [
      "Отправьте эту ссылку тому, с кем хотите вести бюджет.",
      "Кто её откроет, увидит все записи и сможет добавлять свои.",
      `Работает один раз, до ${until}.`,
    ].join("\n"),
  /** Plain: goes into Telegram's share dialog next to the link. */
  inviteShareText: "Приглашаю вести общий бюджет в mon22r. Ссылка работает один раз.",
  offerTitle: (ownerName: string) =>
    ownerName === "" ? "Вас приглашают в общий бюджет" : `${esc(ownerName)} приглашает вас в общий бюджет`,
  offer: [
    "Вы увидите все записи, счета и планы и сможете добавлять и править их.",
    "Остальные увидят ваше имя и то, что вы запишете.",
  ].join("\n"),
  offerOwnLedger: "Ваш собственный бюджет сохранится и снова откроется, если вы выйдете из общего.",
  confirmRemove: (name: string) =>
    `<b>Убрать «${esc(name)}» из бюджета?</b>\nДоступ закроется сразу, уже сделанные записи останутся.`,
  confirmLeave: (ownerName: string) =>
    `<b>Выйти из общего бюджета?</b>\n${ownerName === "" ? "" : `Владелец: ${esc(ownerName)}. `}Ваши записи останутся в нём. Вернуться можно по новому приглашению.`,

  remindersTitle: "Напоминания",
  eveningAt: (time: string) => `Каждый день в ${time}, если за день нет записей`,
  eveningOff: "Вечернее напоминание выключено",
  digest: (on: boolean) => `Итоги недели по понедельникам: ${on ? "приходят" : "выключены"}`,
  sharedEntries: (on: boolean) => `Записи других участников: ${on ? "приходят" : "выключены"}`,
  remindersNote: "О регулярных платежах и ожидаемых доходах бот спрашивает в их день, после 10:00.",

  /** `late` is the day of a payment that was due before today. */
  payment: (name: string, amount: string, late: string | null) =>
    `<b>${esc(name)}</b> · ${amount}\n${late === null ? "Платёж сегодня. Уже оплачено?" : `Платёж был ${late}. Оплачено?`}`,
  income: (name: string, amount: string) => `<b>${esc(name)}</b> · ${amount}\nОжидается сегодня. Уже пришло?`,
  evening: "Сегодня вы ещё ничего не записали.\nЕсли были расходы, хватит одной строки: <code>кофе 350</code>",
} as const;

/** Button labels of the screens. Plain text. */
export const screenButtons = {
  back: (label: string) => `‹ ${label}`,
  forward: (label: string) => `${label} ›`,
  month: "Месяц",
  older: "‹ Раньше",
  newer: "Позже ›",
  paid: "Оплачено",
  paidFor: (name: string) => `Оплачено: ${name}`,
  skip: "Пропустить",
  arrived: "Пришло",
  arrivedFor: (name: string) => `Пришло: ${name}`,
  invite: "Пригласить",
  sendInvite: "Отправить приглашение",
  revokeInvite: "Отозвать приглашение",
  join: "Присоединиться",
  notNow: "Не сейчас",
  removePerson: (name: string) => `Убрать: ${name}`,
  remove: "Убрать",
  keep: "Оставить",
  leave: "Выйти",
  stay: "Остаться",
  noReminder: "Не напоминать",
  chosen: (label: string) => `✓ ${label}`,
  digest: (on: boolean) => `Итоги недели: ${on ? "выключить" : "включить"}`,
  sharedEntries: (on: boolean) => `Записи других: ${on ? "выключить" : "включить"}`,
} as const;

/** The exported file. Plain text: it is read by a spreadsheet, and captions are sent without a parse mode. */
export const exported = {
  kinds: {
    expense: "расход",
    income: "доход",
    refund: "возврат",
    transferOut: "перевод со счёта",
    transferIn: "перевод на счёт",
  },
  everything: "Все записи",
  caption: (what: string, count: number) => `${what} · ${count === 0 ? "записей нет" : entryCount(count)}`,
} as const;
