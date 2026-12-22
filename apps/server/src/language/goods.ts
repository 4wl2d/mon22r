import { stemOf } from "./forms.js";
import { table, type Words, wordSet } from "./words.js";

/**
 * Common purchases, shops and services by what they are for. `names` lists the category names a group belongs to,
 * the closest first; a later line is used only when no category fits an earlier one.
 */
export type Group = {
  readonly names: readonly string[];
  readonly words: readonly string[];
  /** Shops named like things. They keep their name or follow a preposition: `в магните`, while `магниты` are things. */
  readonly shops?: string;
  readonly phrases?: string;
  /** Phrases whose words mean something else apart: `стиральная машина`, `дом отдыха`. */
  readonly idioms?: string;
  /** Only goods. What is bought for them is something else: `горшок для цветов`, while `коврик для йоги` is for sport. */
  readonly goods?: true;
};

/** Food from a shop and from a café alike. */
export const FOOD = "еда питание food";
const TRANSPORT = "транспорт проезд transport";

/** Words are nominative and may be matched in any form, `EXACT` ones aside. Phrases are separated by commas. */
const GROUPS: readonly Group[] = [
  {
    names: ["продукты бакалея супермаркет супермаркеты groceries", FOOD],
    words: [
      "продукты хлеб батон булка лаваш молоко кефир йогурт творог сметана сыр масло яйца яйцо мясо курица фарш колбаса",
      "кола сосиски рыба овощи фрукты картошка картофель помидоры огурцы лук морковь капуста яблоки бананы апельсины мандарины",
      "виноград арбуз ягоды клубника зелень крупа гречка рис макароны мука сахар соль специи перец печенье конфеты шоколад",
      "мороженое пельмени вареники сырок торт орехи майонез кетчуп сладости снеки чипсы сок минералка супермаркет гипермаркет рынок groceries supermarket",
      "пятерочка дикси ашан вкусвилл лидл спар макси меркатор карфур",
      "maxi idea lidl aldi tesco kaufland carrefour billa spar roda aman aroma univerexport mercator tempo rewe edeka",
      "auchan biedronka penny konzum sainsburys waitrose asda mercadona migros coop dis",
    ],
    shops: "магнит лента перекресток идеа идея",
    phrases: "кофе в зернах, кофе зерновой, кофе молотый, молотый кофе, азбука вкуса, яндекс лавка, mega maxi",
    goods: true,
  },
  { names: ["алкоголь напитки"], words: ["вино пиво алкоголь водка виски коньяк шампанское"], goods: true },
  {
    names: ["кофе кофейни кофейня coffee", "кафе кофейни cafe", "вне рестораны общепит", FOOD],
    words: [
      "кофе капучино латте эспрессо американо раф какао матча кофейня coffee cappuccino latte starbucks старбакс costa",
    ],
    goods: true,
  },
  {
    names: ["кафе общепит фастфуд вне cafe", "рестораны restaurants", FOOD],
    words: [
      "кафе обед ужин завтрак ланч бизнес-ланч столовая пицца пиццерия суши роллы бургер бургерная шаурма шаверма шашлык",
      "фастфуд макдональдс макдак перекус пекарня бистро донер кебаб самса чебурек рамен бурек плескавица чевапи",
      "mcdonalds mcdonald's kfc wolt glovo pizza sushi burger lunch dinner breakfast",
    ],
    shops: "вольт",
    phrases: "burger king, бургер кинг, вкусно и точка, яндекс еда, доставка еды, delivery club, pizza hut",
    goods: true,
  },
  // Not eaten out.
  { names: [FOOD], words: [], idioms: "завтрак дома, обед дома, ужин дома" },
  { names: ["рестораны ресторан", "кафе вне общепит", FOOD], words: ["ресторан restaurant"] },
  { names: ["бары бар", "рестораны", "развлечения"], words: ["бар паб pub"] },
  {
    names: ["такси taxi", TRANSPORT],
    words: ["такси таксист убер uber bolt lyft freenow ситимобил indriver индрайвер taxi"],
    phrases: "яндекс go, яндекс такси, yandex go, yandex taxi, car go",
  },
  {
    names: [`${TRANSPORT} метро автобус`],
    words: [
      "метро автобус трамвай троллейбус маршрутка электричка проезд проездной транспорт каршеринг делимобиль ситидрайв",
      "аэроэкспресс поезд blablacar busplus bus tram train",
    ],
    phrases: "карта тройка, транспортная карта, bus plus",
  },
  {
    names: ["машина авто автомобиль бензин топливо car", TRANSPORT],
    words: [
      "бензин бенз дизель солярка заправка машина авто мойка колесо резина азс парковка стоянка автомойка шиномонтаж шины осаго каско техосмотр автосервис запчасти",
      "автозапчасти антифриз омыватель лукойл газпромнефть роснефть lukoil omv shell petrol parking",
    ],
    phrases:
      "мойка машины, ремонт машины, замена масла, поменял масло, заменил масло, моторное масло, масло в двигатель, штраф гибдд, nis petrol, платная дорога",
  },
  {
    names: ["жилье аренда квартира ипотека housing rent", "дом home"],
    words: ["аренда ипотека квартира rent"],
    phrases: "аренда квартиры, съемная квартира",
  },
  {
    names: ["коммуналка жкх жку коммунальные utilities", "жилье квартира", "дом home"],
    words: [
      "коммуналка жкх жку квартплата электричество электроэнергия свет отопление водоснабжение инфостан infostan struja",
    ],
    phrases: "счет за воду, счет за свет, счет за газ, вывоз мусора, коммунальные услуги, коммунальные платежи",
  },
  {
    names: ["связь интернет телефон мобильная мобильный internet"],
    words: [
      "интернет мобильный связь симка симкарта роуминг esim мтс билайн мегафон теле2 ростелеком internet",
      "mts tele2 yettel telenor a1 sbb telekom vodafone",
    ],
    phrases: "мобильная связь, оплата телефона, сим карта, orion telekom",
  },
  {
    names: ["здоровье аптека медицина лекарства врачи health"],
    words: [
      "аптека лекарство лекарства таблетки витамины врач доктор стоматолог зубной зуб лечение операция мазь капли очки анализы клиника поликлиника больница узи",
      "мрт прививка терапевт психолог психотерапевт линзы окулист apoteka benu pharmacy",
    ],
    phrases: "dr max",
    idioms: "курс массажа, курс лечения, курс уколов, курс процедур, курс антибиотиков",
  },
  {
    names: ["одежда обувь вещи clothes", "покупки шопинг shopping"],
    words: [
      "одежда обувь кроссовки куртка джинсы футболка платье брюки штаны носки свитер пальто шапка рубашка юбка ботинки",
      "сапоги туфли кеды шорты сандалии рюкзак сумка ремень купальник пижама варежки шарф пуховик толстовка перчатки zara h&m uniqlo bershka reserved primark c&a",
    ],
    shops: "зара остин",
    phrases: "pull&bear, new yorker, gloria jeans, глория джинс, massimo dutti, нижнее белье",
    goods: true,
  },
  {
    names: ["дети детское детям ребенок kids"],
    words: ["подгузники памперсы игрушка игрушки коляска садик няня кружок секция"],
    phrases: "детское питание, детская смесь, детский мир, детская одежда, детская обувь",
    idioms: "детский сад",
  },
  {
    names: ["животные питомцы питомец зоо кот кошка собака pets"],
    words: ["корм ветеринар ветклиника наполнитель поводок зоомагазин груминг кот кошка собака"],
    phrases: "корм коту, корм кошке, корм собаке, лекарство коту, кошачий корм, pet shop",
  },
  {
    names: ["развлечения отдых досуг entertainment"],
    words: [
      "кино кинотеатр театр концерт музей выставка боулинг караоке клуб квест цирк зоопарк аквапарк кальян бильярд",
      "стим steam playstation cineplexx настолка cinema матч",
    ],
    idioms: "колесо обозрения",
  },
  {
    names: ["подписки подписка сервисы subscriptions"],
    words: [
      "подписка netflix нетфликс spotify спотифай youtube icloud chatgpt кинопоиск иви okko dropbox notion patreon vpn впн",
    ],
    phrases:
      "премиум подписка, яндекс плюс, yandex plus, google one, apple music, apple one, telegram premium, youtube premium",
  },
  {
    names: ["путешествия путешествие отпуск поездки travel"],
    words: [
      "авиабилет авиабилеты отель гостиница хостел booking booking.com airbnb самолет перелет виза aviasales авиасейлс тур",
      "экскурсия ryanair hotel",
    ],
    phrases: "wizz air, air serbia, билет на самолет, билеты на самолет",
    idioms: "дом отдыха",
  },
  {
    names: ["красота уход косметика beauty"],
    words: [
      "парикмахер парикмахерская стрижка маникюр педикюр косметика парфюм духи барбершоп барбер эпиляция брови ресницы",
      "косметолог sephora летуаль лэтуаль",
    ],
    phrases: "салон красоты, золотое яблоко, рив гош",
  },
  { names: ["подарки подарок gifts"], words: ["подарок подарки открытка сувенир сувениры"] },
  { names: ["подарки подарок gifts"], words: ["цветы букет"], goods: true },
  {
    names: ["образование обучение учеба курсы education"],
    words: [
      "курс курсы учеба университет репетитор учебник учебники школа обучение вебинар тренинг udemy coursera skyeng",
    ],
  },
  { names: ["книги books", "образование обучение"], words: ["книга книги"], goods: true },
  {
    names: ["спорт фитнес спортзал sport", "здоровье health"],
    words: ["спорт спортзал фитнес тренажерка бассейн йога тренировка тренер протеин decathlon декатлон gym"],
    phrases: "sport vision, абонемент в зал, тренажерный зал",
  },
  {
    names: ["дом хозтовары быт home"],
    words: [
      "мебель икеа ikea jysk посуда лампочка лампочки полотенце хозтовары уборка пылесос леруа emmezeta bauhaus obi",
    ],
    phrases: "бытовая химия, туалетная бумага, стиральный порошок, постельное белье, леруа мерлен, leroy merlin",
  },
  { names: ["ремонт", "дом home"], words: ["ремонт стройматериалы"] },
  {
    names: ["техника электроника гаджеты electronics"],
    words: [
      "ноутбук наушники компьютер монитор клавиатура чехол телевизор планшет принтер роутер",
      "колонка мышка зарядка повербанк смартфон айфон iphone gigatron mediamarkt днс dns мвидео эльдорадо",
      "tehnomanija",
    ],
  },
  {
    names: ["техника электроника гаджеты electronics"],
    words: ["холодильник утюг чайник микроволновка стиралка посудомойка кофемашина кофеварка"],
    idioms: "стиральная машина, посудомоечная машина, сушильная машина, швейная машина, кофейная машина",
    goods: true,
  },
  // Known, but not enough to say what was bought.
  {
    names: [],
    words: [
      "билет билеты телефон товар чай вода газ чаевые доставка сигареты булочка велосипед самокат мыло шампунь попкорн прокат аптечка dm lilly rossmann nis bmw spa vip pro max ssd hdd usb led app art bio eco xxl ozon озон",
    ],
  },
  {
    names: [],
    words: [],
    phrases: "аренда машины, аренда авто, ремонт телефона, ремонт обуви",
    idioms: "дом культуры, дом быта, дом престарелых, детский дом, торговый дом",
  },
];

export const FOOD_GROUPS: readonly Group[] = GROUPS.filter(({ names }) => names.includes(FOOD));

/**
 * Words that never change, so `метры` and `каска` are other things, and words whose other forms are: `кружки` are
 * mugs, `курс массажа` is no `курсы массажа`.
 */
const EXACT = wordSet(
  "кофе кафе какао латте капучино эспрессо американо матча бистро суши виски макси такси метро авто каско кино караоке",
  "стим иви узи идеа кружок курсы кола",
);

/** The part of a word that is the same in all its forms. */
export function rootOf(key: string): string {
  return EXACT.has(key) ? key : stemOf(key);
}

export type Thing = {
  readonly group: Group;
  readonly word: string;
  readonly shop?: true;
  readonly idiom?: true;
};

const THINGS = new Map<string, Thing>();
for (const group of GROUPS) {
  const [phrases, idioms] = [group.phrases, group.idioms].map((list) => list?.split(", ") ?? []);
  const things: readonly Thing[] = [
    ...group.words.flatMap((line) => line.split(" ")).map((word) => ({ group, word })),
    ...(group.shops?.split(" ") ?? []).map((word) => ({ group, word, shop: true as const })),
    ...(phrases ?? []).map((word) => ({ group, word })),
    ...(idioms ?? []).map((word) => ({ group, word, idiom: true as const })),
  ];
  for (const thing of things) {
    const root = thing.word.split(" ").map(rootOf).join(" ");
    if (!THINGS.has(root)) THINGS.set(root, thing);
  }
}

const LONGEST = 3;

/** A purchase the dictionary knows, by its words in any form. */
export function thingOf(...keys: readonly string[]): Thing | null {
  const root = keys.map(rootOf).join(" ");
  const thing = THINGS.get(root) ?? null;
  return thing === null || keys.length > 1 || isFormOf(thing.word, keys[0] ?? "", root) ? thing : null;
}

const ADJECTIVE = /^(?:ая|яя|ое|ый|ой|ые|ую|юю|[иы]х|[иы]ми?|[ое]го|[ое]му)$/;

/** `сырая` and `зелёный` are adjectives that only share their beginning with `сыр` and `зелень`. */
function isFormOf(word: string, key: string, root: string): boolean {
  const [own, ending] = [word.slice(root.length), key.slice(root.length)];
  if (word === key || ADJECTIVE.test(own)) return true;
  if (/^и[йе]$/.test(ending)) return /^и./.test(own);
  return ending === "ой" ? /^[аыи]$/.test(own) : !ADJECTIVE.test(ending);
}

export function isKnownThing(key: string): boolean {
  return thingOf(key) !== null;
}

export function isExactThing(key: string): boolean {
  return thingOf(key)?.word === key;
}

/** What such a group is called when nothing of it is left to sell or to give back. */
const USED_UP =
  /(?:^| )(?:еда|алкоголь|бар|рестораны|транспорт|коммунальные|интернет|здоровье|развлечения|подписки|красота|спорт)(?: |$)/;
const ALSO_USED_UP = wordSet(
  "чай вода газ чаевые доставка попкорн прокат сигареты булочка корм наполнитель подгузники памперсы",
);

/** `кофе`, `такси`, `стрижка`: nobody sells it on or takes it back to the shop, as they do with `куртка`. */
export function isUsedUp(key: string): boolean {
  const thing = thingOf(key);
  return thing !== null && (thing.group.names.some((name) => USED_UP.test(name)) || ALSO_USED_UP.has(thing.word));
}

/** Known, and nothing that is told by its watts: `обед`, `маникюр`, but not `чайник` and `лампочка`. */
export function isWithoutPower(key: string): boolean {
  const thing = thingOf(key);
  return thing !== null && thing.group.names.length > 0 && !thing.group.names.some((name) => /техника|дом/.test(name));
}

/** Everything in a note the dictionary knows. Longer phrases first, so `кофе в зёрнах` is not a cup of coffee. */
export function thingsIn(keys: readonly string[]): readonly (Thing & { readonly at: number })[] {
  const found: (Thing & { readonly at: number })[] = [];
  for (let index = 0; index < keys.length; ) {
    let taken = 1;
    for (let length = Math.min(LONGEST, keys.length - index); length > 0; length -= 1) {
      const thing = thingOf(...keys.slice(index, index + length));
      if (thing === null) continue;
      found.push({ ...thing, at: index });
      taken = length;
      break;
    }
    index += taken;
  }
  return found;
}

/**
 * Words too general to say what the money was for, each with the words beside which it keeps its usual meaning.
 * Beside any other word it means something else: `моторное масло`, `ремонт часов`, `магнит на холодильник`.
 */
const GENERAL = table<string>({
  аренда: "квартира комната студия апартаменты дом дача жилье хата",
  ремонт:
    "квартира комната дом дача жилье кухня ванная санузел туалет балкон коридор подъезд крыша пол потолок стена окно окон дверь кран сантехника косметический капитальный",
  мойка: "машина авто автомобиль тачка кузова салон",
  заправка: "машина авто автомобиль тачка бак газпром нис",
  колесо: "машина авто автомобиль тачка запасное литое зимнее летнее",
  масло:
    "сливочное растительное подсолнечное оливковое кокосовое топленое кунжутное льняное кукурузное жарка салат каша",
  соль: "поваренная морская каменная йодированная крупная мелкая",
  магнит: "продукты супермаркет гипермаркет",
  лента: "продукты супермаркет гипермаркет",
  стрижка: "женская мужская детская модельная волосы борода челка",
  перчатки: "женские мужские детские зимние теплые кожаные замшевые вязаные шерстяные",
  ремень: "женский мужской кожаный брючный брюки джинсы",
  чехол: "телефон смартфон айфон планшет ноутбук наушники силиконовый кожаный прозрачный",
  игрушка: "детская мягкая деревянная развивающая",
});
/** These need a word beside them to mean anything. */
const EMPTY = "билет абонемент магазин доставка заказ посылка покупка товар прокат оплата счет чек взнос долг перевод";
const COMPANY = new Map<string, Words>([
  ...EMPTY.split(" ").map((word) => [stemOf(word), new Set<string>()] as const),
  ...Object.entries(GENERAL).map(([word, others]) => [stemOf(word), stemsOf(others)] as const),
]);
/** How good, whose and how often. Nothing about what it is. */
const QUALITIES = stemsOf(
  "новый старый большой маленький хороший дешевый дорогой вкусный свежий домашний мой наш ежемесячный",
);

function stemsOf(words: string): Words {
  return new Set(words.split(" ").map(stemOf));
}

export function isGeneral(key: string): boolean {
  return COMPANY.has(stemOf(key));
}

/** Whether a general word keeps its meaning beside another one: `аренда` beside `квартиры`. */
export function keepsMeaning(general: string, other: string): boolean {
  return QUALITIES.has(stemOf(other)) || COMPANY.get(stemOf(general))?.has(stemOf(other)) === true;
}

/** People who are paid for what they do: `был у врача`, while `у аптеки` is only a place. */
const SPECIALISTS = stemsOf(
  "врач доктор стоматолог терапевт психолог психотерапевт окулист косметолог парикмахер барбер репетитор тренер няня ветеринар",
);

export function isSpecialist(key: string): boolean {
  return SPECIALISTS.has(stemOf(key));
}
