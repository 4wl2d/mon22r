/** Word lists of the grammar. All words are keys: lower case, `е` for `ё`. */

export type Words = ReadonlySet<string>;

export function wordSet(...lines: readonly string[]): Words {
  return new Set(lines.flatMap((line) => line.split(" ")));
}

/** What typed words stand for. It has no prototype, so `constructor` is as unknown as any other word. */
export function table<T>(entries: Readonly<Record<string, T>>): Readonly<Record<string, T>> {
  return Object.assign(Object.create(null), entries);
}

/** Past tense in all its forms: `купи` gives купил, купила, купило, купили. */
function past(stems: string): string {
  return stems
    .split(" ")
    .flatMap((stem) => [`${stem}л`, `${stem}ла`, `${stem}ло`, `${stem}ли`])
    .join(" ");
}

export const PREPOSITIONS = wordSet("в во на за с со из изо от до для по к ко у о об про при под над через без между");
export const CONJUNCTIONS = wordSet("и или а но да плюс");

/** Said before an entry and never part of what it was for. */
export const FILLERS = wordSet(
  "я мы вы ну вот а и еще потом затем сразу сначала также тоже просто примерно приблизительно около где-то почти ровно всего итого",
  "же тут вроде наверное пиши отметь отметьте повтори запиши запишите записать запомни добавь добавьте добавить внеси внести забыл забыла забыли",
  "уже пожалуйста плиз спасибо спс сумма привет здравствуйте бот",
);
export const TO_ME = wordSet("мне нам вам");
export const MONEY = wordSet("деньги денег деньгами бабки бабок бабло бабла");
/** Nouns for the entry itself. They go when nothing but the amount or `на`, `за` follows. */
export const ENTRY_NOUNS = wordSet("покупка оплата платеж списание");
/** These say only that it is an entry: `расход кофе 350`. */
export const SPENDING_NOUNS = wordSet("расход расходы трата траты");

const SPENDING_VERBS = wordSet(
  past("купи покупа закупи прикупи докупи приобре потрати истрати растрати затрати заплати уплати оплати проплати"),
  past("доплати выплати плати отда да взя заказа выложи спусти выпи съе сходи съезди погаси вызва арендова"),
  past("забронирова стои положи пополни заеха"),
  "зашел зашла зашли расплатился расплатилась расплатились рассчитался рассчиталась рассчитались",
  "внес внесла внесли ушло ушла ушли ушел вышло вышла вышли вышел обошелся обошлась обошлось обошлись стоит",
  "снял сняла сняли списали списано списалось потрачено оплачено куплено заплачено уплачено трачу плачу покупаю оплачиваю беру",
  "купить оплатить заплатить потратить скинулся скинулась скинулись сбросился сбросилась сбросились",
);

export function isSpendingVerb(key: string): boolean {
  return SPENDING_VERBS.has(key);
}

/** Verbs of spending that may be said of what came in as well: `взял аванс`, `зп вышла 120000`, `за работу заплатили`. */
const UNSURE = wordSet(
  past("взя да стои положи пополни"),
  "беру стоит вышло вышла вышли вышел снял сняла сняли внесли рассчитались",
  "заплатили уплатили оплатили проплатили доплатили выплатили отдали",
);
/** What is done with money that came in: `отметили премию`, `прогулял зарплату`. */
const CELEBRATING = wordSet(past("отмети отмеча отпразднова празднова обмы обмыва прогуля пропи прое"));

/** Whether the money went out, whatever else is said: `потратил зарплату`, `после премии купил телефон`. */
export function surelySpends(key: string): boolean {
  const isMeal = /^(?:обед|ужин|завтрак|еда|заправка|стрижка)$/.test(noteOfVerb(key) ?? "");
  return (SPENDING_VERBS.has(key) && !UNSURE.has(key)) || CELEBRATING.has(key) || isMeal;
}

/** Nouns with the ending of a verb: `сколько зал`, `сколько кола`. */
const NOT_PAST = wordSet(
  "зал стол бокал футбол волейбол баскетбол материал журнал канал подвал вокзал сериал кола скала пила одеяло начало",
  "недели модели детали отели медали персонал мангал пенал акула школа мыло дело дела тело мало зеркало капитал портал",
  "чехол нал нала пол пола котел угол укол прикол протокол пчела стул стула соли доли квартал ритуал интервал балл",
);

/** Any verb in the past, by its form: `проел`, `оставила`, `накопилось`. */
export function isPastVerb(key: string): boolean {
  return /[аеиоуыя]л(?:[аои]|ся|[аои]сь)?$/.test(key) && !NOT_PAST.has(key);
}

/** Verbs that say what the money was for by themselves. */
const VERB_NOTES: readonly (readonly [string, Words])[] = [
  ["обед", wordSet(past("пообеда"))],
  ["ужин", wordSet(past("поужина"))],
  ["завтрак", wordSet(past("позавтрака"))],
  ["еда", wordSet(past("пое перекуси"))],
  ["заправка", wordSet(past("заправи"), "заправился заправилась заправились")],
  ["стрижка", wordSet("постригся постриглась подстригся подстриглась")],
  ["подарок", wordSet(past("подари"))],
  ["подработка", wordSet(past("подработа"))],
];

export function noteOfVerb(key: string): string | null {
  return VERB_NOTES.find(([, verbs]) => verbs.has(key))?.[0] ?? null;
}

/** Income by itself. Exact forms: `премиум` and `доходный` are something else. */
export const INCOME_NOUNS = wordSet(
  "зп з/п зпшка зпшку зарплата зарплату зарплаты зарплатой получка получку аванс премия премию доход доходы приход",
  "пенсия пенсию стипендия стипендию пособие пособия дивиденды гонорар подработка подработку фриланс отпускные больничные продажа продажи бонус",
  "клиент заказчик",
  "стипуха стипуху стипа стипу халтура халтуру шабашка шабашку калым премиальные выручка выручку прибыль заработок",
  "премии аванса пенсии стипендии возмещение матпомощь начисление надбавка надбавку",
  "декретные компенсация компенсацию субсидия субсидию грант выигрыш наследство поступление зачисление",
  "сверхурочные приз призовые маткапитал роялти",
  "кэшбэк кэшбек кешбэк кешбек кэшбеком манибэк манибек cashback salary соцвыплата вычет дивы",
);
/** The same when nothing is said that they describe: `детские 12000` are an allowance, `детские ботинки 3000` are not. */
export const LONE_INCOME = wordSet("детские больничный командировочные суточные подъемные");
/** Paid to somebody these are a cost: `зарплата няне`, `аванс мастеру`. */
export const PAY_NOUNS = wordSet(
  "зп з/п зарплата зарплату аванс премия премию премии пособие компенсация компенсацию возмещение гонорар бонус",
  "сверхурочные приз",
);

export const INCOME_VERBS = wordSet(
  past("получи заработа подработа наработа прода выигра поступи зачисли начисли выручи"),
  "пришло пришла пришли пришел получено зачислено начислено премировали выдали дали подарили прислали перечислили упал упало упала упали",
  "капнуло капнула прилетело прилетела нашел нашла нашли компенсировали возместили возместила",
  "зачислен зачислена зачислены",
);
/** Income when it is said to come to the person: `мне перевели`, `Петя скинул`. */
export const GIVING_VERBS = wordSet(
  past("переве скину кину закину отправи присла высла посла перечисли да отда верну одолжи заплати оплати выплати"),
  past("подари положи пополни подкину подогна сброси докину накину остави"),
  past("перекину переброси подброси переда доплати вручи возмести компенсирова"),
  "скинулись сбросились",
  "принес принесла принесли занес занесла занесли помог помогла помогли",
);
/** People who pay because they owe it. When anybody else `оплатил`, it is spending: `муж оплатил интернет`. */
export const PAYERS =
  /^(?:(?:клиент|заказчик|арендатор|квартирант|начальник|партнер|студент)ы?|клиентк[аи]|заказчиц[аы]|студентк[аи]|учени(?:к|ки|ца|цы)|покупател[ьи]|покупательниц[аы]|жил(?:ец|ьцы)|квартирантк[аи]|работодатель|шеф|страховая|банк|фирма|компания|работа|государство|суд)$/;
/** The same after `от`: `5000 от работы`. */
export const PAYERS_FROM =
  /^(?:работы|фирмы|компании|конторы|банка|биржи|брокера|страховой|государства|соцзащиты|фонда)$/;
/** Family with one budget: `жена отдала 1500 за маникюр` is spending too. */
export const HOUSEHOLD = wordSet("жена муж сын дочь дочка ребенок дети");
/** What arrives and is paid for, not received as money: `пришла посылка`, `получил штраф`. */
export const ARRIVING_BILLS = wordSet(
  "посылка посылку посылки счет счета платежка платежку платежки штраф штрафы квитанция квитанцию заказ заказы налог доставка доставку пени пеня пеню",
  "паспорт загранпаспорт права визу справка справку карту",
);
/** Income that comes back every month by its nature. */
export const RECURRING_INCOME = wordSet(
  "зп з/п зарплата зарплату получка получку аванс пенсия пенсию стипендия стипендию пособие аренда аренду",
);

export const DEBTS = wordSet("долг долга долги займ займа заем");
export const LOANS = wordSet("взаймы кредит займ заем микрозайм микрокредит ссуду");
/** Rented out or handed in for money, while other things that are `сдал` were returned to a shop. */
export const RENTED_OUT = wordSet(
  "квартиру комнату дом дачу гараж жилье бутылки макулатуру металл металлолом квартиры комнаты дома дачи гаража",
);

export const SENDING_WORDS = wordSet(
  past("переве скину кину закину отправи высла посла перечисли переброси отложи"),
  "перевод",
);
