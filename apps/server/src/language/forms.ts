import type { Token } from "./tokens.js";
import { table } from "./words.js";

/**
 * Russian word forms, as far as the grammar needs them: a rough stem to compare two forms of one word,
 * and a nominative only where it is certain. Everything takes and returns keys (`keyOf`) unless said otherwise.
 */

const ENDINGS = [
  ["иями", "ями", "ами", "ыми", "ими", "ого", "его", "ому", "ему", "иях", "иям", "ией"],
  ["ая", "яя", "ое", "ее", "ые", "ие", "ый", "ий", "ой", "ей", "ую", "юю", "ою", "ею", "ом", "ем", "ам", "ям"],
  ["ах", "ях", "ов", "ев", "ых", "их", "ым", "им", "ия", "ию", "ии", "ью"],
  ["а", "я", "о", "е", "у", "ю", "ы", "и", "ь", "й"],
].flat();

/** `карта`, `карты`, `картой` give one stem, and so do `кошелёк` and `кошелька`. Latin words stay whole. */
export function stemOf(key: string): string {
  if (!/^[а-я-]+$/.test(key)) return key;
  const ending = ENDINGS.find((candidate) => key.endsWith(candidate) && key.length - candidate.length >= 2);
  const stem = ending === undefined ? key : key.slice(0, -ending.length);
  // The vowel that comes and goes: кошел-е-к, кошель-к-а.
  const settled = stem.replace(/[еоь]([кц])$/, "$1");
  return settled.length >= 3 ? settled : stem;
}

/** Words whose `-у` or `-ю` is not a feminine accusative, or whose nominative is another word. */
const OBLIQUE = table<string>({
  меню: "меню",
  рагу: "рагу",
  тофу: "тофу",
  какаду: "какаду",
  интервью: "интервью",
  чаю: "чай",
  сахару: "сахар",
  сыру: "сыр",
  луку: "лук",
  перцу: "перец",
  хлеба: "хлеб",
  молока: "молоко",
  мяса: "мясо",
  сыра: "сыр",
  чая: "чай",
  пива: "пиво",
  вина: "вино",
  воды: "вода",
  еды: "еда",
  бензина: "бензин",
  продуктов: "продукты",
  фруктов: "фрукты",
  овощей: "овощи",
  цветов: "цветы",
  сигарет: "сигареты",
  лекарств: "лекарства",
  таблеток: "таблетки",
  подарков: "подарки",
  игрушек: "игрушки",
  яиц: "яйца",
  зарплату: "зарплата",
});

/** Places after `в`. */
const PLACES = table<string>({
  магазине: "магазин",
  супермаркете: "супермаркет",
  маркете: "маркет",
  аптеке: "аптека",
  ресторане: "ресторан",
  баре: "бар",
  клубе: "клуб",
  столовой: "столовая",
  кофейне: "кофейня",
  пекарне: "пекарня",
  пиццерии: "пиццерия",
  пятерочке: "пятёрочка",
  магните: "магнит",
  ленте: "лента",
  театре: "театр",
  музее: "музей",
  салоне: "салон",
  парикмахерской: "парикмахерская",
  поликлинике: "поликлиника",
  больнице: "больница",
  отеле: "отель",
  гостинице: "гостиница",
  бассейне: "бассейн",
  спортзале: "спортзал",
  зале: "зал",
});
/** Places after `на`. Only this case is one: `на рынок` may be what the money was for. */
const PLACES_ON = table<string>({
  рынке: "рынок",
  заправке: "заправка",
  мойке: "мойка",
  почте: "почта",
  вокзале: "вокзал",
  авито: "авито",
  озоне: "озон",
});

/** Nominative by dictionary. Null when the word is not listed. */
export function knownNominative(key: string): string | null {
  return OBLIQUE[key] ?? null;
}

const PLACE_NAMES = new Map(Object.values(PLACES).map((name) => [stemOf(name.replaceAll("ё", "е")), name]));

/** A place that was visited: `в магазине`, `в магазин`, `на рынке`. Null for anything that is not one. */
export function placeName(key: string, preposition: string): string | null {
  if (preposition === "на") return PLACES_ON[key] ?? null;
  return /^во?$/.test(preposition) ? (PLACES[key] ?? PLACE_NAMES.get(stemOf(key)) ?? null) : null;
}

/** `пиццу` → `пицца`, `зимнюю` → `зимняя`. Null for a word that is not a feminine accusative by its ending. */
export function feminineNominative(text: string): string | null {
  const endings = [
    ["ую", "ая"],
    ["юю", "яя"],
    ["у", "а"],
    ["ю", "я"],
  ] as const;
  // `дал бездомному`, `нищему` are datives of adjectives.
  if (!/^[\p{Script=Cyrillic}-]{3,}$/u.test(text) || /(?:ному|тому|вому|[щш]ему)$/i.test(text)) return null;
  const found = endings.find(([ending]) => text.endsWith(ending));
  return found === undefined ? null : text.slice(0, -found[0].length) + found[1];
}

/** Relatives, helpers and pets: nominative, genitive, dative. */
const PEOPLE = [
  "мама мамы маме",
  "мать матери матери",
  "папа папы папе",
  "отец отца отцу",
  "родители родителей родителям",
  "брат брата брату",
  "сестра сестры сестре",
  "жена жены жене",
  "муж мужа мужу",
  "сын сына сыну",
  "дочь дочери дочери",
  "дочка дочки дочке",
  "ребенок ребенка ребенку",
  "дети детей детям",
  "малыш малыша малышу",
  "внук внука внуку",
  "внучка внучки внучке",
  "внуки внуков внукам",
  "бабушка бабушки бабушке",
  "дедушка дедушки дедушке",
  "дед деда деду",
  "тетя тети тете",
  "дядя дяди дяде",
  "теща тещи теще",
  "тесть тестя тестю",
  "свекровь свекрови свекрови",
  "друг друга другу",
  "друзья друзей друзьям",
  "подруга подруги подруге",
  "девушка девушки девушке",
  "парень парня парню",
  "сосед соседа соседу",
  "соседка соседки соседке",
  "соседи соседей соседям",
  "коллега коллеги коллеге",
  "коллеги коллег коллегам",
  "няня няни няне",
  "врач врача врачу",
  "учитель учителя учителю",
  "репетитор репетитора репетитору",
  "тренер тренера тренеру",
  "мастер мастера мастеру",
  "водитель водителя водителю",
  "курьер курьера курьеру",
  "таксист таксиста таксисту",
  "уборщица уборщицы уборщице",
  "домработница домработницы домработнице",
  "помощник помощника помощнику",
  "помощница помощницы помощнице",
  "хозяин хозяина хозяину",
  "хозяйка хозяйки хозяйке",
  "арендодатель арендодателя арендодателю",
  "арендатор арендатора арендатору",
  "квартирант квартиранта квартиранту",
  "квартирантка квартирантки квартирантке",
  "покупатель покупателя покупателю",
  "продавец продавца продавцу",
  "заказчик заказчика заказчику",
  "клиент клиента клиенту",
  "клиентка клиентки клиентке",
  "заказчица заказчицы заказчице",
  "ученик ученика ученику",
  "ученица ученицы ученице",
  "ученики учеников ученикам",
  "студент студента студенту",
  "гости гостей гостям",
  "начальник начальника начальнику",
  "работодатель работодателя работодателю",
  "сотрудник сотрудника сотруднику",
  "сотрудники сотрудников сотрудникам",
  "жилец жильца жильцу",
  "жильцы жильцов жильцам",
  "арендаторы арендаторов арендаторам",
  "квартиранты квартирантов квартирантам",
  "клиенты клиентов клиентам",
  "заказчики заказчиков заказчикам",
  "покупатели покупателей покупателям",
  "партнер партнера партнеру",
  "шеф шефа шефу",
  "официант официанта официанту",
  "зять зятя зятю",
  "невестка невестки невестке",
  "племянник племянника племяннику",
  "племянница племянницы племяннице",
  "родственники родственников родственникам",
  "ребята ребят ребятам",
  "рабочие рабочих рабочим",
  "строители строителей строителям",
  "юрист юриста юристу",
  "сантехник сантехника сантехнику",
  "электрик электрика электрику",
  "психолог психолога психологу",
  "логопед логопеда логопеду",
  "массажист массажиста массажисту",
  "парикмахер парикмахера парикмахеру",
  "бухгалтер бухгалтера бухгалтеру",
  "грузчики грузчиков грузчикам",
  "кот кота коту",
  "котенок котенка котенку",
  "пес пса псу",
  "щенок щенка щенку",
  "павел павла павлу",
].map((line) => line.split(" "));

/** Common first names and their short forms. */
const NAMES =
  "азат александр александра алексей алена алеша алина алиса алла алсу амина амир анастасия анатолий андрей анна антон аня арина аркадий артем артур богдан борис боря вадим валентин валентина валера валерия валя ваня варвара варя василий вася вера вероника вика виктор виктория виталий витя влад владимир владислав вова всеволод вячеслав галина галя гена геннадий георгий глеб горан гоша григорий гриша даниил даня дарья даша денис диана дима димон дмитрий драган ева евгений евгения егор екатерина елена елизавета елица женя жора зина зоран зоя иван ивана игнат игорь ильдар илья инна ира ирина карина катя кира кирилл клара коля колян константин костя кристина ксения ксюша лариса лена леня леонид лера леха леша лешка лида лиза лика лука люба люда людмила майя макар макс максим марат маргарита марина мария марк марко матвей маша мила милана милена милица милош мирон михаил миша надя назар настя наталья наташа ника никита николай нина оксана олег олеся ольга оля паша петр петя платон полина регина римма рита рома роман руслан рустам саня саша света светлана семен сеня сергей серега сережа сережка слава снежана соня софия софья стас степан тамара таня тарас татьяна тимофей тимур толя тома ульяна фаина федор филипп эдик эдуард элина эльвира эля юлия юля юра юрий яна ярослав".split(
    " ",
  );

function casesOfName(name: string): readonly [string, string, string] {
  const root = name.slice(0, -1);
  if (name.endsWith("ия")) return [name, `${root}и`, `${root}и`];
  if (name.endsWith("я")) return [name, `${root}и`, `${root}е`];
  if (name.endsWith("а")) return [name, `${root}${/[гкхжчшщ]$/.test(root) ? "и" : "ы"}`, `${root}е`];
  if (/[йь]$/.test(name)) return [name, `${root}я`, `${root}ю`];
  return [name, `${name}а`, `${name}у`];
}

const DECLINED_NAMES = NAMES.map(casesOfName);
const FIRST_NAMES = new Map(DECLINED_NAMES.flatMap((forms) => forms.map((form) => [form, forms[0]] as const)));

/** `максу` → `макс`, `свету` → `света`. Null for a word that is no first name from the list. */
export function firstName(key: string): string | null {
  return FIRST_NAMES.get(key) ?? FIRST_NAMES.get(feminineNominative(key) ?? "") ?? null;
}

const DECLINED = [...PEOPLE, ...DECLINED_NAMES];
const NOMINATIVE_PEOPLE = new Set(DECLINED.map((forms) => forms[0]));
const GENITIVE_PEOPLE = new Set(DECLINED.map((forms) => forms[1]));
const DATIVE_PEOPLE = new Set(DECLINED.map((forms) => forms[2]));

export function isPersonDoing(token: Token | undefined): boolean {
  return token !== undefined && NOMINATIVE_PEOPLE.has(token.key);
}

export function isPersonFrom(token: Token | undefined): boolean {
  return token !== undefined && (GENITIVE_PEOPLE.has(token.key) || isNameLike(token, /[аяыи]$/));
}

/** `отдала ему`, `перевёл ей`: whoever it is, the money went there. */
export function isPronounTo(token: Token): boolean {
  return /^(?:ему|ей|им)$/.test(token.key);
}

/** Somebody money goes to: `маме`, `Пете`, `ему`, and a capitalized word that looks like a name in the dative. */
export function isPersonTo(token: Token | undefined): boolean {
  return token !== undefined && (DATIVE_PEOPLE.has(token.key) || isPronounTo(token) || isNameLike(token, /[еую]$/));
}

/** `за Петю`, `за маму`: the accusative, which is the genitive for men. */
export function isPersonObject(token: Token): boolean {
  return NOMINATIVE_PEOPLE.has(feminineNominative(token.key) ?? "") || GENITIVE_PEOPLE.has(token.key);
}

/** `маме`, `маму` → `мама`, `репетитора` → `репетитор`. Null for a name that is not listed. */
export function personName(token: Token): string | null {
  const name = DECLINED.find((forms) => forms[2] === token.key || forms[1] === token.key)?.[0];
  if (name === undefined) return null;
  return /^\p{Lu}/u.test(token.text) ? name.charAt(0).toUpperCase() + name.slice(1) : name;
}

/** People who are paid for what they do. When one of them came and somebody `отдал 5000`, it was the writer. */
export const WORKERS =
  /^(?:мастер|сантехник|электрик|курьер|водитель|таксист|грузчики?|рабочи[йе]|строител[ьи]|няня|сиделка|уборщица|домработница|помощни(?:к|ца)|репетитор|учител[ья]|учительница|тренер|врач|доктор|массажист|психолог|логопед|парикмахер|бухгалтер|юрист|продавец|официант|хозя(?:ин|йка)|арендодатель|садовник|ветеринар)$/;

const MANY = /[ыи]$|^(?:ребята|друзья|рабочие)$/;
const EITHER = /^(?:саша|женя|валя|слава|коллега)$/;
/** Men who are called like women by the ending. */
const MEN =
  /^(?:папа|дедушка|дядя|алеша|боря|ваня|вася|витя|вова|гена|гоша|гриша|даня|дима|жора|илья|коля|костя|лева|леня|леша|лешка|миша|никита|паша|петя|рома|сеня|сережа|сережка|толя|юра)$/;

/** Whether the verb may be about this person: `мама отдала`, `Петя отдал`, but not `Петя отдала`, `мастер отдали`. */
export function agreesWith({ key }: Token, deed: string): boolean {
  // `рассчиталась` is of the same person as `рассчитала`.
  const verb = deed.replace(/с[яь]$/, "");
  if (/[лсз]и$/.test(verb)) return MANY.test(key);
  if (MANY.test(key)) return false;
  const isMan = MEN.test(key) || !(/[ая]$/.test(key) || /^(?:мать|дочь|свекровь)$/.test(key));
  return EITHER.test(key) || isMan !== verb.endsWith("ла");
}

/** `Пети` → `Пете`, `мамы` → `маме`. Null for a name that is not listed. */
export function personDative(token: Token): string | null {
  const dative = DECLINED.find((forms) => forms.includes(token.key))?.[2];
  if (dative === undefined) return null;
  return /^\p{Lu}/u.test(token.text) ? dative.charAt(0).toUpperCase() + dative.slice(1) : dative;
}

const NOT_A_NAME = new Set(
  "я мы сам сама вот там тут потом опять снова тогда да нет ну раз сначала долг займ".split(" "),
);

/** Somebody a list cannot know: `Жора вернул долг`. The word right before the verb agrees with it as a subject. */
export function isSubject(token: Token | undefined, verb: string): boolean {
  if (token?.kind !== "word" || NOT_A_NAME.has(token.key)) return false;
  return verb.endsWith("ла") ? /[ая]$/.test(token.key) : verb.endsWith("л") && /[^еоуюыиэ]$/.test(token.key);
}

const ACCOUNT_WORDS = new Map(
  "карта карточка кредитка дебетовка счёт вклад депозит копилка накопительный сберегательный брокерский кошелёк наличные заначка"
    .split(" ")
    .map((word) => [stemOf(word.replace("ё", "е")), word] as const),
);

/** A word for an account, even when no account has that name yet. */
export function isAccountWord(key: string): boolean {
  return ACCOUNT_WORDS.has(stemOf(key));
}

/** `кредитки` → `кредитка`. Null for a word that means no account. */
export function accountWord(key: string): string | null {
  return ACCOUNT_WORDS.get(stemOf(key)) ?? null;
}

/** The first word of a message is capitalized by the keyboard, so its capital says nothing. */
function isNameLike(token: Token, ending: RegExp): boolean {
  return (
    token.index > 0 && /^\p{Lu}\p{Ll}{2,}$/u.test(token.text) && /^[а-я]+$/.test(token.key) && ending.test(token.key)
  );
}

/** Where something is, in the form no movement has: `на карте`, `на счету`, `в кошельке`, `на наличных`. */
export function isPlaceForm(key: string): boolean {
  return key === "счету" || /(?:[бвгджзклмнпрстфхцчшщ]е|[аяыи]х)$/.test(key);
}

/** Whether a feminine adjective and the word after it may stand in one case. True for the other adjectives. */
export function agree(adjective: string, noun: string): boolean {
  if (/(?:ой|ей)$/.test(adjective)) return /(?:[ыи]|[оеу]й|ью|е)$/.test(noun);
  if (/(?:ую|юю)$/.test(adjective)) return /[ую]$/.test(noun);
  return true;
}

/** An adjective before a noun makes one phrase with it: `детский дом`, `быстрая еда`. */
export function looksLikeAdjective(key: string): boolean {
  return /^[а-я-]{2,}(?:ий|ый|ой|ая|яя|ое|ее|ые|ие|ую|юю|ого|его|ых|их)$/.test(key);
}
