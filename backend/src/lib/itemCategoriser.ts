import { categoryDescription, findExistingCategory, taxonomyEntry, taxonomyKeyForName, type ExpenseKind, type TaxonomyKey } from "./expenseTaxonomy";
import type { CategoryAlternative } from "./categoryHistory";
import { editDistance } from "./historyMatching";
import { expenseConcept, supplierConcept, supplyConcept } from "./purchaseLanguage";
import { expenseIntent } from "./expenseIntent";
import { productUse, textileInput } from "./productUse";
import { categoryFromMeaning } from "./categoryModel";
import { LEXICON } from "./itemLexicon";
import { neighbourClassOf } from "./itemNeighbours";

/**
 * Local, deterministic categorisation of receipt lines — step 3 of D0-03
 * ("normalized keywords"), after explicit owner history.
 *
 * No receipt text leaves the server for this: every decision is a keyword
 * match against a Philippine retail vocabulary, read in the context the
 * receipt itself provides. It works in two steps, deliberately kept apart:
 *
 *   1. WHAT the line is — a product class ("personal care", "fuel"), from the
 *      item's own words, falling back to the kind of shop it came from.
 *   2. WHOSE expense it is — business first. The same bottle of shampoo is
 *      stock on a sari-sari store's restocking run, a supply for a salon,
 *      and personal care for a consultant. The business type, the
 *      quantities and the rest of the receipt decide which.
 *
 * Every decision carries a confidence. "medium" is the ceiling: D0-03 caps
 * anything not written by the owner below "high". "low" marks the ones the
 * owner should look at, and a line nothing supports is left uncategorised
 * rather than guessed at.
 */

export type ProductClass =
  | "staple_food" | "snack_drink" | "alcohol_tobacco" | "personal_care" | "household" | "cleaning" | "medicine"
  | "office_supply" | "printing" | "packaging" | "store_supply"
  | "office_equipment" | "electronics" | "appliance" | "kitchenware" | "furniture" | "hardware"
  | "fuel" | "electricity" | "water" | "telecom" | "transport" | "rent" | "bank_fee" | "license" | "tax" | "insurance"
  | "advertising" | "software" | "professional" | "repair" | "salary" | "training"
  | "clothing" | "agri_input" | "restaurant_meal" | "school" | "entertainment";

/** Goods a shop can sell on, and a household also buys. */
const CONSUMER_GOODS: ReadonlySet<ProductClass> = new Set([
  "staple_food", "snack_drink", "alcohol_tobacco", "personal_care", "household", "cleaning", "medicine",
]);

/**
 * The vocabulary, per class. Each entry is a word or the start of one, matched
 * at a word boundary in the lower-cased line: "alco" matches "ALCO" and
 * "ALCOHOL", which matters because registers abbreviate. A trailing space
 * ends the word ("cham " is the gum, not "champion"). Brands and unambiguous
 * phrases count for more than generic nouns (weight 3 vs 2): "EFFICASCENT OIL"
 * is a liniment, not cooking oil, and the brand is what says so.
 */
interface Vocabulary {
  strong?: string[];
  words: string[];
  /** Whole words only — too short or too common to match as a prefix. */
  exact?: string[];
}

const VOCABULARY: Record<ProductClass, Vocabulary> = {
  staple_food: {
    strong: ["century", "ligo", "555", "argentina", "purefoods", "cdo", "san marino", "holiday", "del monte", "ufc",
      "datu puti", "silver swan", "mama sita", "lucky me", "nissin", "payless", "quickchow", "golden tower", "longkou",
      "swallow", "fiesta", "clara ole", "lady s choice", "ladys choice", "knorr", "magic sarap", "ajinomoto", "maggi",
      "bear brand", "alaska", "nido", "birch tree", "anchor", "milo", "ovaltine", "nescafe", "kopiko", "great taste",
      "san mig coffee", "blend 45", "lipton", "gardenia", "reno", "spam", "hunt s", "hunts", "jolly", "carnation",
      "angel", "dari creme", "star margarine", "baguio oil", "minola", "golden fiesta", "youngs town", "jufran",
      "mang tomas", "tender juicy", "maling", "dinorado", "sinandomeng", "marca pina", "delmonte", "eden ",
      "koko krunch", "lm pc", "lm go", "3n1", "3in1"],
    words: ["rice", "bigas", "sugar", "asukal", "flour", "harina", "vinegar", "suka", "patis", "catsup", "ketchup",
      "soy sauce", "toyo", "banana sauce", "tomato sauce", "seasoning", "vetsin", "bouillon", "sardin", "tuna",
      "corned", "crndbeef", "cornbeef", "beef loaf", "meat loaf", "luncheon", "vienna", "sausage", "hotdog", "longganisa",
      "tocino", "chicken", "pork", "beef", "bangus", "tilapia", "galunggong", "noodle", "pancit", "canton", "sotanghon",
      "bihon", "misua", "miswa", "vermicelli", "odong", "spaghetti", "pasta", "macaroni", "bread", "pandesal", "loaf",
      "milk", "gatas", "evap", "condensada", "condensed", "creamer", "coffee", "kape", "cereal", "oatmeal", "oats",
      "munggo", "garlic", "onion", "sibuyas", "tomato", "kamatis", "potato", "patatas", "carrot", "cabbage",
      "repolyo", "vegetable", "gulay", "calamansi", "butter", "margarine", "cheese", "mayonnaise", "peanut butter",
      "liver spread", "yeast", "shortening", "cooking oil", "palm oil", "canola", "coconut oil", "pepper", "paminta",
      "sauce", "atsuete", "achuete", "quezo", "queso", "all purp", "fruit cocktail", "hashbrown", "hash brown",
      "spare rib", "pork rib", "beef rib",
      // Drink and dessert syrups: the longer phrase outweighs medicine's "syrup" ("AMBROXOL SYRUP" stays medicine).
      "caramel syrup", "vanilla syrup", "hazelnut syrup", "fructose", "fructose syrup", "simple syrup", "sugar syrup", "brown sugar syrup",
      "maple syrup", "pancake syrup", "chocolate syrup", "strawberry syrup", "flavored syrup", "flavoured syrup",
      "wintermelon syrup"],
    // "mayo" and "mongo" are whole words: as prefixes they claim "MAYORS PERMIT" and "MONGOL PENCIL".
    exact: ["malagkit", "bugas", "humay", "monay", "saging", "salt", "asin", "egg", "eggs", "itlog", "oil", "tea", "ham", "fish", "isda", "baboy", "manok", "beans", "corn",
      "mayo", "mongo", "sard", "chkn", "htdg", "msg", "spag", "sce", "ribs"],
  },
  snack_drink: {
    strong: ["oishi", "jack n jill", "jnj", "piattos", "nova", "chippy", "super crunch", "cheezy", "rebisco", "skyflakes",
      "sky flakes", "fita", "my san", "mysan", "hansel", "cream o", "wafello", "calcheese", "beng beng", "cloud 9",
      "choc nut", "white rabbit", "snowbear", "kendi", "columbia", "frutos", "halls", "mentos", "hany", "maxx", "cham ",
      "starcup", "coco fruit", "fres ", "happy nuts", "super bawang", "boy bawang", "clover", "tortillos", "v cut", "lays",
      "pringles", "nagaraya", "growers", "coke", "coca cola", "pepsi", "sprite", "royal tru", "mountain dew", "7up",
      "rc cola", "tang ", "zesto", "minute maid", "gatorade", "pocari", "powerade", "cobra", "sting", "yakult", "wilkins",
      "potato crisp", "nature spring", "absolute", "summit", "zest o", "presto", "bingo", "combi", "magic flakes", "nissin wafer",
      "stik o", "chiz curls", "potato corner", "babble", "c2 ", "selecta", "nestea", "eight oclock", "chooey", "stork",
      "vitamilk", "dutch mill", "chuckie", "mogu", "monde", "fudgee", "lemon square", "marie ", "richeese", "nips ",
      "flat tops", "potchi", "v fresh", "doublemint", "natures spring", "dingdong", "ding dong", "ricola", "nest chuc", "magnum", "sparkle", "dewberry", "ice cream"],
    words: ["chips", "cracker", "cracklin", "biscuit", "bisct", "cookie", "wafer", "candy", "candies", "lollipop",
      "bubble gum", "chocolate", "choco", "marshmallow", "jelly", "peanut", "popcorn", "pretzel", "snack", "pastry",
      "softdrink", "soft drink", "soda", "juice", "iced tea", "energy drink", "mineral water", "purified water",
      "bottled water", "mint candy", "menthol"],
    exact: ["gum", "nuts", "cola", "drink", "drinks", "mint", "cndy", "bsct", "mnthl", "turon", "mismo"],
  },
  alcohol_tobacco: {
    strong: ["san miguel", "red horse", "pale pilsen", "ginebra", "emperador", "tanduay", "gilbey", "alfonso", "marlboro",
      "fortune", "mighty", "winston", "philip morris", "hope ", "camel", "lucky strike", "kulafu"],
    words: ["beer", "brandy", "whisky", "whiskey", "vodka", "liquor", "lambanog", "cigarette", "cigar", "tobacco", "vape"],
    exact: ["gin", "rum", "wine", "yosi"],
  },
  personal_care: {
    strong: ["safeguard", "palmolive", "dove", "silka", "belo", "lux ", "petrolatum", "olay", "nivea", "pond s", "ponds", "johnson",
      "babyflo", "rexona", "closeup", "close up", "colgate", "hapee", "sensodyne", "creamsilk", "cream silk",
      "sunsilk", "head shoulders", "bioderm", "kojie", "likas", "casino", "green cross", "whisper", "modess", "charmee",
      "pampers", "eq diaper", "huggies", "gillette", "vaseline", "cetaphil", "axe", "grips", "gatsby", "pantene", "maternity pad",
      "rejoice", "clear ", "hygienix", "bluebell", "baby oil", "head and sh", "eq dry", "crmsilk", "sunslk"],
    words: ["shampoo", "conditioner", "soap", "sabon", "body wash", "lotion", "deodorant", "deoltn", "toothpaste",
      "toothbrush", "tooth", "dental", "mouthwash", "cotton bud", "c bud", "napkin", "feminine", "diaper", "wipes",
      "baby powder", "bbypwd", "razor", "shaver", "shaving", "cologne", "perfume", "fragrance", "hair wax", "hairwax",
      "pomade", "hair gel", "facial", "face wash", "sunscreen", "whitening", "whtng", "alcohol", "alco", "ethyl",
      "isopropyl", "sanitizer", "petroleum jelly", "hand wash", "hanky", "nail cutter", "nail polish", "lipstick", "cosmetic"],
    exact: ["deo", "gel", "wax", "spf", "comb", "shmp"],
  },
  household: {
    words: ["tissue", "toilet paper", "bathroom tissue", "paper towel", "2ply", "3ply", "matches", "posporo", "lighter",
      "candle", "kandila", "battery", "batteries", "flashlight", "light bulb", "mosquito coil", "katol", "air freshener",
      "charcoal", "uling", "trash bag", "garbage bag", "cling wrap", "aluminum foil", "kitchen towel", "hanger", "clothespin",
      "insect spray", "baygon", "raid", "sanicare", "eveready", "glade", "planggana", "palanggana", "mosquito",
      "glue board", "rat glue"],
    strong: ["femme", "facial tissue"],
    exact: ["bulb", "ply", "tabo", "tsu"],
  },
  cleaning: {
    strong: ["zonrox", "clorox", "downy", "surf", "tide", "ariel", "breeze", "champion", "pride", "joy dish", "axion",
      "lysol", "domex", "mr muscle", "smart dish", "smart d", "calla", "wings", "del fabric", "vim", "scotch brite",
      "scotchbrite", "joy ", "panlaba"],
    words: ["detergent", "laundry", "bleach", "fabric conditioner", "fabcon", "dishwashing", "dshwshng", "d wshng",
      "dish washing", "disinfectant", "cleaner", "cleanser", "toilet bowl", "sponge", "scrub", "mop", "broom", "walis",
      "basahan", "glass cleaner", "muriatic", "stain remover", "floor wax"],
    exact: ["rag", "dwl", "clnr"],
  },
  medicine: {
    strong: ["biogesic", "neozep", "bioflu", "decolgen", "alaxan", "medicol", "enervon", "centrum", "solmux", "diatabs",
      "kremil", "efficascent", "vicks", "tiger balm", "katinko", "white flower", "betadine", "band aid", "ceelin",
      "cherifer", "conzace", "stresstabs", "myra", "robitussin", "tuseran", "dolfenal", "ascof", "lagundi", "salonpas"],
    words: ["paracetamol", "ibuprofen", "mefenamic", "amoxicillin", "antibiotic", "vitamin", "ascorbic", "multivitamin",
      "capsule", "syrup", "cough", "loperamide", "antacid", "liniment", "bandage", "gauze", "first aid", "face mask",
      "thermometer", "medicine", "gamot", "ointment", "antiseptic"],
  },
  office_supply: {
    words: ["bond paper", "ream", "pad paper", "notebook", "ballpen", "ball pen", "pencil", "marker", "highlighter",
      "eraser", "sharpener", "ruler", "folder", "envelope", "stapler", "staple", "paper clip", "binder", "scotch tape",
      "masking tape", "glue", "scissors", "cutter", "post it", "sticky note", "index card", "record book", "ledger",
      "receipt book", "logbook", "columnar", "rubber band", "correction tape", "whiteboard", "board marker", "clipboard",
      "fastener", "puncher", "art paper", "cartolina", "manila paper"],
    exact: ["pen", "pens", "clip", "clips", "tape"],
  },
  printing: {
    words: ["ink", "toner", "cartridge", "photo paper", "sticker paper", "photocopy", "xerox", "printing", "lamination",
      "laminat", "print "],
  },
  packaging: {
    strong: ["ecopro"],
    words: ["plastic bag", "sando bag", "cellophane", "ice bag", "paper bag", "styro", "food pack", "meal box",
      "packaging", "bubble wrap", "ziplock", "zip lock", "foil tray", "disposable", "spoon", "fork", "cutlery", "chopstick",
      "container", "paper cup", "plastic cup", "cup lid", "carton", "twine", "label", "sealer", "shrink wrap"],
    exact: ["cup", "cups", "lid", "lids", "box", "boxes", "straw", "straws", "labo"],
  },
  store_supply: {
    words: ["uniform", "apron", "hairnet", "hair net", "glove", "price tag", "tag gun", "shopping bag", "name plate"],
  },
  office_equipment: {
    words: ["printer", "calculator", "photocopier", "scanner", "laminator", "shredder", "projector", "typewriter",
      "label maker", "time clock"],
  },
  electronics: {
    words: ["laptop", "computer", "desktop", "monitor", "keyboard", "mouse", "cellphone", "smartphone", "charger",
      "usb", "sandisk", "flash drive", "hard drive", "ssd", "memory card", "sd card", "router", "modem", "headset", "earphone",
      "speaker", "cctv", "camera", "power bank", "powerbank", "hdmi", "cable", "ipad", "tablet pc"],
  },
  appliance: {
    strong: ["gas range", "gas stove", "gas burner", "induction cooker", "gas oven", "water pump",
      "irrigation pump", "submersible pump", "electric pump", "pressure washer", "rice cooker", "coffee maker", "electric fan", "water dispenser", "electric kettle"],
    words: ["refrigerator", "freezer", "chiller", "stove", "oven", "microwave", "rice cooker", "blender", "mixer",
      "air fryer", "fryer", "griddle", "kettle", "electric fan", "aircon", "air conditioner", "water dispenser",
      "weighing scale", "cash register", "showcase", "grill", "juicer", "coffee maker", "vacuum"],
    exact: ["ref", "pos", "fan", "scale"],
  },
  kitchenware: {
    strong: ["chopping board", "food tong", "water dipper"],
    words: ["basin", "canister", "peeler", "ladle", "strainer", "colander", "kaldero", "kawali", "frying pan", "casserole",
      "tumbler", "pitcher", "dipper", "serving tray", "food tray"],
    exact: ["tong", "tongs", "tray", "trays"],
  },
  furniture: {
    words: ["table", "chair", "stool", "shelf", "shelves", "cabinet", "drawer", "display case", "bench", "desk", "sofa",
      "counter top", "rack"],
  },
  hardware: {
    strong: ["barber shears", "hair cutting scissors", "hairdressing scissors", "barber scissors", "pruning shears",
      "garden hoe", "garden rake", "farm tools", "boysen", "davies", "stanley", "makita", "bosch", "black decker", "cable tie"],
    words: ["hammer", "screwdriver", "plier", "wrench", "drill", "handsaw", "nail", "screw", "bolt", "hinge", "padlock",
      "paint", "roller", "cement", "gravel", "hollow block", "plywood", "lumber", "pipe", "pvc", "faucet",
      "wire", "electrical tape", "outlet", "circuit breaker", "ladder", "rope", "chain", "sealant", "epoxy", "sandpaper",
      "extension cord", "tool", "plug"],
    exact: ["sand", "asarol", "pala", "rake", "shovel", "shears", "hoe"],
  },
  fuel: {
    strong: ["petron", "caltex", "seaoil", "phoenix", "cleanfuel", "unioil"],
    words: ["gasoline", "diesel", "unleaded", "xtra advance", "blaze", "turbo diesel", "v power", "fuel", "kerosene",
      "lpg", "butane", "gaas", "solane", "gasul"],
  },
  electricity: {
    strong: ["meralco", "veco", "visayan electric", "davao light", "cepalco"],
    words: ["electricity", "electric bill", "power bill", "kwh", "kilowatt"],
  },
  water: {
    strong: ["mcwd", "maynilad", "manila water"],
    words: ["water bill", "water district", "cubic meter", "water service", "water consumption"],
  },
  telecom: {
    strong: ["pldt", "converge", "sky cable", "dito", "sun cellular", "globe at home", "gomo", "tnt"],
    words: ["internet", "wifi", "broadband", "fiber", "prepaid load", "e load", "eload", "load wallet", "postpaid",
      "sim card", "data plan", "mobile data", "regular load", "call and text"],
    exact: ["load", "sim"],
  },
  transport: {
    strong: ["lbc", "j and t", "jnt express", "ninja van", "lalamove", "grab", "angkas", "joyride", "move it", "2go",
      "autosweep", "easytrip", "xde", "entrego", "flash express"],
    words: ["delivery fee", "delivery charge", "shipping fee", "shipping", "freight", "courier", "taxi", "jeepney",
      "tricycle", "toll", "parking", "padala", "forwarding", "trucking", "booking fee"],
    exact: ["fare", "bus"],
  },
  rent: {
    words: ["rent", "rental", "lease", "stall fee", "space fee", "monthly dues", "association dues"],
  },
  bank_fee: {
    words: ["bank charge", "transfer fee", "transaction fee", "gcash fee", "cash in fee",
      "convenience fee", "processing fee", "annual fee", "atm fee", "remittance fee", "cash out fee"],
  },
  license: {
    words: ["permit", "barangay clearance", "clearance", "registration", "license", "licence", "fire safety",
      "sanitary permit", "cedula", "community tax", "business name", "renewal fee", "mayor s permit", "dti"],
  },
  tax: {
    words: ["percentage tax", "income tax", "withholding tax", "tax payment", "real property tax", "amilyar",
      "bir form", "vat payment", "tax due"],
  },
  insurance: {
    words: ["insurance", "insurance premium", "policy premium", "pru life", "sun life", "philam", "fire insurance"],
  },
  advertising: {
    words: ["advertis", "facebook ads", "fb ads", "boost", "tarpaulin", "tarp", "flyer", "brochure", "signage",
      "banner", "calling card", "business card", "poster", "promo material", "marketing"],
    exact: ["ads", "sign"],
  },
  software: {
    strong: ["canva", "adobe", "microsoft", "office 365", "google workspace", "shopify", "quickbooks", "xero", "zoom"],
    words: ["subscription", "software", "license key", "cloud storage", "domain", "web hosting", "hosting"],
  },
  professional: {
    words: ["consultation", "consultancy", "legal fee", "notarial", "notary", "accounting fee", "bookkeeping",
      "audit fee", "professional fee", "lawyer", "attorney", "retainer"],
  },
  repair: {
    strong: ["cleaning service"],
    words: ["repair", "maintenance", "spare part", "tune up", "change oil", "vulcaniz", "overhaul", "labor fee",
      "calibration", "cleaning service"],
    exact: ["parts"],
  },
  salary: {
    words: ["salary", "salaries", "wage", "payroll", "basic pay", "sweldo", "honorarium", "overtime pay", "13th month"],
  },
  training: {
    words: ["seminar", "training", "workshop", "webinar", "certification", "course fee"],
  },
  clothing: {
    words: ["shirt", "tshirt", "t shirt", "pants", "shorts", "blouse", "skirt", "jacket", "shoes", "sandals",
      "slippers", "tsinelas", "socks", "underwear", "brief", "panty", "sweater", "hoodie"],
    // "dress" is a whole word: as a prefix it claims "WHOLE DRESSED CHKN".
    exact: ["bra", "cap", "hat", "dress", "dresses"],
  },
  agri_input: {
    words: ["fertilizer", "abono", "urea", "seeds", "seedling", "pesticide", "herbicide", "insecticide", "fungicide",
      "hog feed", "chicken feed", "poultry feed", "feeds", "pellet", "fingerling", "vaccine", "dewormer"],
  },
  restaurant_meal: {
    strong: ["chickenjoy", "chicken joy", "lechon manok", "big mac", "mcchicken", "yumburger", "halo halo", "frappuccino", "milk tea",
      "milktea"],
    words: ["staff lunch", "staff meal", "team lunch", "employee lunch", "value meal", "combo", "burger", "fries", "rice meal", "silog", "sisig", "bulalo", "lomi", "pizza",
      "sandwich", "latte", "cappuccino", "americano", "frappe", "platter", "pares", "tapsilog", "tosilog", "longsilog", "sundae", "buffet",
      "dine in"],
    exact: ["meal", "meals"],
  },
  school: {
    words: ["tuition", "school fee", "enrollment", "enrolment", "school uniform", "textbook", "school supplies"],
  },
  entertainment: {
    strong: ["netflix", "spotify", "disney", "hbo", "youtube premium", "steam"],
    words: ["movie", "cinema", "concert", "karaoke", "videoke", "game", "toy", "ticket"],
  },
};

for (const { phrase, cls, kind } of LEXICON) {
  const vocabulary = VOCABULARY[cls];
  if (kind === "strong") (vocabulary.strong ??= []).push(phrase);
  else if (kind === "exact") (vocabulary.exact ??= []).push(phrase);
  else vocabulary.words.push(phrase);
}

function escape(word: string): string {
  // Item text is normalised to single spaces, so a space in a word is literal
  // — including a trailing one, which is what ends a short brand name.
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, " ");
}

/** One vocabulary entry, matched on its own so a longer phrase is never hidden behind a shorter one. */
interface Phrase { cls: ProductClass; group: "strong" | "words" | "exact"; weight: number; pattern: RegExp }

/** Entries by their first character: a line is only tested against those its words could start. */
const PHRASES = new Map<string, Phrase[]>();
for (const [cls, vocabulary] of Object.entries(VOCABULARY) as [ProductClass, Vocabulary][]) {
  for (const group of ["strong", "words", "exact"] as const) {
    for (const entry of vocabulary[group] ?? []) {
      const pattern = new RegExp(`\\b${escape(entry)}${group === "exact" ? "\\b" : ""}`, "g");
      const list = PHRASES.get(entry[0]!) ?? [];
      list.push({ cls, group, weight: group === "strong" ? 3 : 2, pattern });
      PHRASES.set(entry[0]!, list);
    }
  }
}

/** Item text as the vocabulary expects it: lower case, words separated by single spaces, a trailing space. */
function normaliseItemText(text: string): string {
  return `${text.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim()} `;
}

function bestClass(text: string): ProductClass | null {
  const spans: { phrase: Phrase; start: number; end: number }[] = [];
  for (const first of new Set(text.split(" ").map((word) => word[0]))) {
    for (const phrase of PHRASES.get(first ?? "") ?? []) {
      for (const match of text.matchAll(phrase.pattern)) spans.push({ phrase, start: match.index, end: match.index + match[0].length });
    }
  }
  // A word inside another class's longer phrase is part of that phrase, not
  // evidence of its own: "soap" in "DISH SOAP", "chicken" in "CHICKEN FEED".
  const evidence = spans.filter((span) => !spans.some((other) => other.phrase.cls !== span.phrase.cls
    && other.start <= span.start && other.end >= span.end && other.end - other.start > span.end - span.start));

  // Each group (brands, words, whole words) counts once per class, as before.
  const scores = new Map<ProductClass, { score: number; last: number; longest: number; groups: Set<string> }>();
  for (const { phrase, start, end } of evidence) {
    const found = scores.get(phrase.cls) ?? { score: 0, last: -1, longest: 0, groups: new Set<string>() };
    if (!found.groups.has(phrase.group)) {
      found.groups.add(phrase.group);
      found.score += phrase.weight;
    }
    found.last = Math.max(found.last, end);
    found.longest = Math.max(found.longest, end - start);
    scores.set(phrase.cls, found);
  }
  let best: ProductClass | null = null;
  let top = { score: 0, last: -1, longest: 0 };
  // A tie goes to the match that ends later on the line, the noun that ends a
  // name ("FISH CRACKERS"), then to the longer phrase.
  for (const [cls, found] of scores) {
    if (found.score > top.score
      || (found.score === top.score && (found.last > top.last || (found.last === top.last && found.longest > top.longest)))) {
      best = cls;
      top = found;
    }
  }
  return best;
}

const OCR_DIGIT: Record<string, string> = { "0": "o", "1": "i", "5": "s", "8": "b" };

/**
 * Undoes the glyph swaps tesseract makes inside a word ("C0LGATE", "SARDlNES")
 * and splits names a register ran together ("WhiteBreadRS", "FemmeTsu2Ply250").
 * Only tokens that are mostly letters are touched, so sizes ("155G") keep their digits.
 */
function foldOcrSlips(raw: string): string {
  return raw
    .replace(/(?<=[A-Z])l(?=[A-Z])/g, "I")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[A-Za-z0-9]+/g, (token) => {
      const letters = token.replace(/[^A-Za-z]/g, "").length;
      return letters >= 3 && letters > token.length - letters ? token.replace(/[0158]/g, (d) => OCR_DIGIT[d]!) : token;
    })
    // Then part what is still run together with a size: "Tsu2Ply250" reads "Tsu 2 Ply 250".
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2");
}

/**
 * Shorter entries are never matched loosely, because real words sit one letter
 * away: "CHARGES" from "charger". Brands have fewer such neighbours than nouns.
 */
const NEAR_MISS_MIN_BRAND = 7;
const NEAR_MISS_MIN_WORD = 9;

const NEAR_MISS_ENTRIES: { cls: ProductClass; entry: string; words: number }[] = [];
for (const [cls, vocabulary] of Object.entries(VOCABULARY) as [ProductClass, Vocabulary][]) {
  for (const [list, min] of [[vocabulary.strong ?? [], NEAR_MISS_MIN_BRAND], [vocabulary.words, NEAR_MISS_MIN_WORD]] as const) {
    for (const raw of list) {
      const entry = raw.trim();
      if (entry.length >= min) NEAR_MISS_ENTRIES.push({ cls, entry, words: entry.split(" ").length });
    }
  }
}

/**
 * The class of a vocabulary entry one character away from something on the
 * line, or null. Two classes within reach is a tie nobody can call, so null.
 */
function nearMissClass(text: string): ProductClass | null {
  const tokens = text.trim().split(" ");
  const found = new Set<ProductClass>();
  const phrases = new Map<number, string[]>();
  for (const { cls, entry, words } of NEAR_MISS_ENTRIES) {
    if (found.has(cls) || words > tokens.length) continue;
    let grams = phrases.get(words);
    if (!grams) {
      grams = words === 1 ? tokens : Array.from({ length: tokens.length - words + 1 },
        (_, at) => tokens.slice(at, at + words).join(" "));
      phrases.set(words, grams);
    }
    for (const gram of grams) {
      if (gram[0] !== entry[0] || gram.length < entry.length) continue;
      // Entries are word starts, so compare against the start of the line's words.
      const near = [0, 1].some((extra) => editDistance(gram.slice(0, entry.length + extra), entry) <= 1);
      if (near) {
        if (found.size) return null;
        found.add(cls);
        break;
      }
    }
  }
  return found.size === 1 ? [...found][0]! : null;
}

/** `tolerant` marks a class reached only by forgiving an OCR slip. */
function classify(itemName: string): { cls: ProductClass | null; tolerant: boolean } {
  const normalized = normaliseItemText(itemName);
  const exact = bestClass(normalized);
  if (exact) return { cls: exact, tolerant: false };
  const folded = normaliseItemText(foldOcrSlips(itemName));
  const cls = (folded === normalized ? null : bestClass(folded)) ?? nearMissClass(folded);
  return { cls, tolerant: cls !== null };
}

/**
 * What a line is, from its own words — or null when nothing recognisable is
 * on it. Classes score by their strongest evidence; a tie goes to the class
 * listed first in VOCABULARY, which puts everyday goods ahead of the rarer
 * business classes.
 */
export function productClassOf(itemName: string): ProductClass | null {
  return classify(itemName).cls;
}

// ------------------------------------------------------------
// The shop and the business
// ------------------------------------------------------------

export type VendorType =
  | "supermarket" | "hardware" | "pharmacy" | "restaurant" | "fuel_station" | "bookstore" | "electronics_store"
  | "electric_utility" | "water_utility" | "telecom";

const VENDOR_PATTERNS: [VendorType, RegExp][] = [
  ["fuel_station", /\b(petron|shell|caltex|seaoil|phoenix|cleanfuel|unioil|jetti|flying v|gas(?:oline)? station|fuel)\b/],
  ["electric_utility", /\b(meralco|veco|visayan electric|electric coop|electric cooperative|davao light|cepalco)\b/],
  ["water_utility", /\b(mcwd|maynilad|manila water|water district)\b/],
  ["telecom", /\b(pldt|globe telecom|smart communications|converge|sky ?cable|dito)\b/],
  ["pharmacy", /\b(pharmacy|drug ?store|drug|mercury|mercurydrug|watsons|rose pharmacy|south star|southstar ?drug|generika|tgp|botika)\b/],
  ["hardware", /\b(hardware|wilcon|handyman|builders|construction supply|true value)\b/],
  ["bookstore", /\b(national book ?store|office warehouse|expressions|book ?store|pandayan|school and office)\b/],
  ["electronics_store", /\b(abenson|anson|silicon valley|pc express|octagon|villman|appliance|electronics|gadgets|cellular)\b/],
  ["restaurant", /\b(restaurant|resto|cafe|coffee|grill|eatery|carinderia|jollibee|mcdonalds?|mcdo|chowking|greenwich|mang inasal|kfc|starbucks|pizza|burger|lechon|inasal|kitchen|diner|bistro|tea house|milk ?tea|wenphil|wendys|golden arches|red ribbon|goldilocks|bonchon|dunkin|donuts?|ramen|bake ?shop|bakery|shakeys|andoks|chooks|samgyup|food court|fast ?food|canteen)\b/],
  ["supermarket", /\b(gaisano|savemore|save more|puregold|robinsons|shopwise|landmark|waltermart|walter mart|metro|super ?market|hyper ?market|grocery|groceries|mart|market|7 ?eleven|ministop|alfamart|lawson|all day|prince|isetann|pure gold|wholesale|marketplace|rustans|landers|mini ?mart|super ?mart|convenience)\b/],
];

export function vendorTypeOf(vendor: string | null | undefined): VendorType | null {
  if (!vendor?.trim()) return null;
  const text = businessText(vendor);
  const supplier = /\b(supplies|supply|suppliers?|distributors?|wholesale|roasters?|roastery|trading|supermarket|grocery)\b/.test(text);
  return VENDOR_PATTERNS.find(([type, pattern]) => !(type === "restaurant" && supplier) && pattern.test(text))?.[0] ?? null;
}

/** How the business uses what it buys, read from the type the owner gave at onboarding. */
export type BusinessContext = "reseller" | "food" | "agriculture" | "services" | "unknown";

function businessText(value: string): string {
  return normaliseItemText(value.normalize("NFD").replace(/\p{M}/gu, ""));
}

interface BusinessUse {
  context: BusinessContext;
  specialty?: "laundry" | "salon" | "printing" | "clothing" | "hardware" | "online" | "school_supplies" | "agri_supply"
    | "tailoring" | "car_wash" | "water_refilling" | "meat_shop" | "appliances" | "electronics"
    | "studio" | "production" | "professional" | "logistics" | "clinic" | "repair" | "pharmacy" | "grooming" | "lodging" | "fitness";
}

/** "Shop" and "online" describe how a business trades. Its actual work is more specific. */
export function businessUseOf(businessType: string | null | undefined): BusinessUse {
  const text = businessText(businessType ?? "");
  if (/\b(hotel|hostel|inn|resort|lodging|homestay|guest ?house|bed and breakfast|airbnb|pension house)\b/.test(text)) return { context: "services", specialty: "lodging" };
  if (/\b(fitness|gym|yoga|pilates|dance studio|martial arts)\b/.test(text)) return { context: "services", specialty: "fitness" };
  const seller = /\b(?:shops?|store|retail\w*|wholesale\w*|distributor|supplies|dealer|resell\w*|trading)\b/.test(text);
  if (!seller && /\b(?:snack kiosk|kiosk snacks|panciteria|mami|pares|rice bowl|bottled (?:chili|sauce|sardines|fish|condiments)|fish ball|kwek kwek|empanada|eater[yí]|chicken wings|doughnut|donut|lunch box|pasta bar|sandwich|pizza|kiosk food|sushi|siomai|siopao|tapsilog|street food|tuslob buwa|food cart|noodles?|dairy|condiments?|bagoong|tablea|sinamak|bottled drinks)\b/.test(text)) return { context: "food" };
  if (!seller && /\b(?:factory|manufacturer|producer|briquettes?|beadwork|embroidery|embroidered|guitar workshop|wood turning|basket weaving|fabrication|metal works?|handcrafted|handicraft|artisan crafts?|artisan goods|custom furniture|custom made|pottery|crafts? studio)\b/.test(text)
    && !/\b(?:food|coffee|chocolate|meat|snack|dairy|bakery|music|media|film|video|fish|ice cream|sauce)\b/.test(text)) return { context: "services", specialty: "production" };
  if (/\b(?:farm supply|poultry and egg stall|fruit stand|flower stall|bookshop|cosmetics kiosk|(?:fragrance|accessories|beauty products) kiosk|pasalubong center|(?:online|live) \w+ seller|general merchandise|dry goods store)\b/.test(text)) return { context: "reseller" };
  if (/\b(?:roaster(?:y|s)?|coffee roasting|dried (?:fruit|mango) process|(?:juice|smoothie|shake|tea|lemonade) (?:stand|cart|kiosk|stall)|lugaw|goto|pizza (?:delivery|kitchen)|siomai maker|(?:fruit|calamansi) concentrate|tapsihan|snack house|take ?out kitchen|halo halo|takoyaki|burger stand|pares house)\b/.test(text)
    && !/\b(?:retail|equipment|supplies|distributor|dealer)\b/.test(text)) return { context: "food" };
  if (/\b(food|fish|meat|fruit|mango|coffee|dairy|snack|condiments?|chili oil|sauce|beverage|chocolate|pastry|jam|noodle|peanut butter|candy)\b.*\b(process|manufactur|production|maker)/.test(text)) return { context: "food" };
  if (/\b(?:pet|dog|cat|animal) (?:spa|groom|salon)|\bgrooming (?:salon|service|shop)/.test(text)) return { context: "services", specialty: "grooming" };
  if (/\b(photo(?:graphy)? studio|photo booth|photograph(?:y|er)|videograph(?:y|er)|video production|recording studio|film production)\b/.test(text)) {
    return { context: "services", specialty: "studio" };
  }
  if (/\b(cut and sew|contract sewing|handicrafts?|artisanal? (?:soaps?|candles?)|(?:clothing|apparel|garments?|soap|candles?|bags?|jewelry|footwear|leather|basket|sandal|shoe|textile) (?:mak|producer|workshop|craft)|bespoke leather|(?:pottery|ceramics?|weaving) (?:studio|workshop|maker)|manufactur|construction contractor|general contractor|building contractor|construction services|fabricat|woodwork|carpentry|furniture (?:mak|workshop|production)|cabinet mak|joinery|garment production|craft maker|handmade|dress ?making)/.test(text)) {
    return { context: "services", specialty: "production" };
  }
  if (/\b(accounting|bookkeep|law (?:office|firm)|legal services|audit(?:ing)? firm|architect|design studio|consult|tutor(?:ing|ial)|professional services|freelanc|insurance agency)/.test(text)) {
    return { context: "services", specialty: "professional" };
  }
  if (/\b(courier|delivery|freight|truck(?:ing)? service|trucking|transport|logistics|hauling|taxi|shuttle|van rental|car rental)\b/.test(text)) return { context: "services", specialty: "logistics" };
  if (/\b(clinic|dental|veterinar|medical practice)/.test(text)) return { context: "services", specialty: "clinic" };
  if (/\b(plumbing|electrical|air ?con(?:ditioning)?|hvac)\b.*\b(?:service|install|cleaning|contractor|repair)/.test(text)) return { context: "services", specialty: "repair" };
  if (/\b(repair|mechanic|vulcaniz|auto service|talyer)/.test(text)) return { context: "services", specialty: "repair" };
  if (/\b(pharmacy|drug ?store|botika)\b/.test(text)) return { context: "reseller", specialty: "pharmacy" };
  if (!/\b(repair|servic|install|rental|maintenance)/.test(text) && /\b(store|shop|retail|dealer|wholesal|resell|trading|sales|outlet|distribut|tindahan)/.test(text)) {
    if (/\bappliances?\b/.test(text)) return { context: "reseller", specialty: "appliances" };
    if (/\b(electronics|gadgets?|cell ?phones?|computer supplies)\b/.test(text)) return { context: "reseller", specialty: "electronics" };
  }
  if (/\b(hardware|construction supplies)\b/.test(text) && !/\b(repair|service)/.test(text)) return { context: "reseller", specialty: "hardware" };
  if (/\b(?:feeds?|seedlings?|garden supply|agrovet|farm inputs?)\b.*\b(?:dealers?|distributors?|retail\w*|stores?|shops?|supply)\b/.test(text)) return { context: "reseller", specialty: "agri_supply" };
  if (/\b(agri(?:cultural)?|farm|poultry) suppl(y|ies)\b/.test(text)) return { context: "reseller", specialty: "agri_supply" };
  if (/\b(school|office) suppl(y|ies)\b|\bbook ?store\b/.test(text)) return { context: "reseller", specialty: "school_supplies" };
  if (/\b(boutique|ukay|clothing|apparel|garments?|fashion)\b/.test(text) && !/\b(tailor|repair|rental|printing|laundry)/.test(text)) {
    return { context: "reseller", specialty: "clothing" };
  }
  if (/\b(?:bike|bicycle|motorcycle|auto|cellphone|mobile) (?:parts|accessories)\b/.test(text)) return { context: "reseller" };
  if (/\b(?:textile|fabric|tela) (?:retail|shop|store|dealer|wholesal)/.test(text)) return { context: "reseller", specialty: "clothing" };
  if (/\b(wholesal|distribut|resell|grocer|sari sari|(?:fruit|vegetable|produce|seafood|fish|market) stall|retail|trading|merchandis|dealer|tindahan)/.test(text)) return { context: "reseller" };
  if (/\b(tailor|dressmak|sastre|modista|alteration)/.test(text)) return { context: "services", specialty: "tailoring" };
  if (/\b(car ?wash|auto ?detail|carwash)/.test(text)) return { context: "services", specialty: "car_wash" };
  if (/\b(water refill|refilling station|water station|purified water|mineral water station)/.test(text)) return { context: "food", specialty: "water_refilling" };
  if (/\b(meat shop|butcher|karnehan|meat ?stall|meat retail)/.test(text)) return { context: "reseller", specialty: "meat_shop" };
  if (/\b(laundry|laundromat|dry cleaning|wash and fold)\b/.test(text)) return { context: "services", specialty: "laundry" };
  if (/\b(salon|barber|barbershop|parlor|parlour)\b/.test(text)) return { context: "services", specialty: "salon" };
  if (/\b(printing|print shop|photocopy|xerox)/.test(text)) return { context: "services", specialty: "printing" };
  if (/\b(repair|consult|transport|deliver|freelanc|tutor|clinic|studio|agenc|rental)/.test(text)) return { context: "services" };
  if (/\b(food|restaurant|cafe|carinderia|karinderya|eatery|baker|bake shop|cakes?\b|pastry|pastries|dessert|yogurt|ice cream|sweets|food stall|catering|kitchen|canteen|coffee|milk ?tea|snack ?bar|lutong|ulam|kakanin|patisserie|pandesal|panaderya|panaderia|bakeshop|silog|grill|pizzeria|turo turo|juice bar|barbecue|lechon|diner)/.test(text)) return { context: "food" };
  if (/\b(agri|farm|poultry|pigger|livestock|fisher|fish ?pond|ponds?\b|grow out|aquaculture|fishery|hatchery|crop|garden|nurser|plantation|piggery|grower)/.test(text)) return { context: "agriculture" };
  if (/\b(service|spa\b)/.test(text)) return { context: "services" };
  if (/\b(online|e ?commerce|shopee|lazada)\b/.test(text)) return { context: "reseller", specialty: "online" };
  if (/\b(sari|sell|store|shop|mart\b|pharmacy|drug ?store|botika)/.test(text)) return { context: "reseller" };
  return { context: "unknown" };
}

export function businessContextOf(businessType: string | null | undefined): BusinessContext {
  return businessUseOf(businessType).context;
}

// ------------------------------------------------------------
// The decision
// ------------------------------------------------------------

export type CategoryConfidence = "medium" | "low";

export interface CategoryDecision {
  key: TaxonomyKey;
  kind: ExpenseKind;
  confidence: CategoryConfidence;
  /** Whether the item's own words decided it, or only the kind of shop it came from. */
  source: "item" | "shop";
  /** Set when the class came from the nearest-neighbour guess, not the vocabulary: weaker than any word match. */
  guessed?: true;
  semantic?: true;
  competingKey?: TaxonomyKey;
  /** One owner-facing sentence on why, shown when the decision needs a look. */
  reason: string;
}

export interface CategorisableLine {
  name: string;
  quantity: number | null;
}

export interface ReceiptContext {
  businessType: string | null;
  vendor: string | null;
  /** Only apply the stock pattern to the kinds of goods the owner sells. */
  stocksGoods?: boolean | ReadonlySet<ProductClass>;
}

type FiledItem = { description: string; categoryName: string };

/** Selling bottled drinks says nothing about how the same café uses milk or cleaning supplies. */
export function stockedProductClasses(history: FiledItem[]): ReadonlySet<ProductClass> {
  const counts = new Map<ProductClass, { stock: number; total: number }>();
  for (const choice of history) {
    const cls = productClassOf(choice.description);
    if (!cls || !CONSUMER_GOODS.has(cls)) continue;
    const count = counts.get(cls) ?? { stock: 0, total: 0 };
    count.total++;
    if (taxonomyKeyForName(choice.categoryName) === "inventory") count.stock++;
    counts.set(cls, count);
  }
  const stocked = new Set<ProductClass>();
  for (const [cls, { total, stock }] of counts) {
    if (total >= 10 && stock / total >= 0.8) stocked.add(cls);
  }
  return stocked;
}

export function filesGoodsAsStock(history: FiledItem[]): boolean {
  return stockedProductClasses(history).size > 0;
}

/**
 * Whether the receipt as a whole is a restocking run: mostly shop goods, and
 * bought in shop quantities. What decides a lone quantity-1 bottle of shampoo
 * on it is the other forty lines, not the bottle.
 */
function isRestock(classes: (ProductClass | null)[], lines: CategorisableLine[]): boolean {
  const goods = lines.filter((_, index) => {
    const cls = classes[index];
    return cls != null && (CONSUMER_GOODS.has(cls) || cls === "packaging");
  });
  if (goods.length === 0 || goods.length / lines.length < 0.6) return false;
  const quantities = goods.map((line) => line.quantity ?? 1);
  const units = quantities.reduce((total, quantity) => total + quantity, 0);
  // Shop quantities, not a long list: nine lines of one or two each is a household's shop.
  return quantities.filter((quantity) => quantity >= 3).length >= 2 || (units >= 12 && units / goods.length >= 2.5);
}

/**
 * Goods a sari-sari store rarely sells on. For a store they could be stock or
 * the family's food, and nothing on the receipt says which, so the owner picks.
 */
const NOT_SHELF_GOODS = /\b(hash ?brown|frozen|bread loaf|loaf bread|wheat bread|sliced bread)/;

const REASON = {
  stock: "Filed as stock because this receipt looks like a bulk restock.",
  // No note: the owner found it noise on single store-stock lines.
  stockSingle: "",
  resale: "The description says this is for resale.",
  merchandise: "This looks like a product your business sells.",
  supplier: "Your business sells goods like this, and the vendor looks like a wholesale supplier.",
  businessUse: "The description says the business will use this item.",
  staff: "The description mentions food or drinks for staff.",
  supplies: "This looks like a supply your business uses.",
  load: "Filed as stock. Change it if this load was for the store's own phone.",
  ingredient: "Filed as an ingredient. Change it if it was for home.",
  packaging: "Packaging for what you sell.",
  personal: "Looks like a personal purchase. Change it if the business uses it.",
  groceries: "Looks like groceries for home. Change it if the business uses it.",
  business: "Filed as a business expense. Change it if it was for home.",
  meal: "Filed as a business meal. Change it if it was personal.",
  shop: "Guessed from the kind of shop, not the item name.",
  misread: "Read from a name that looks misprinted. Check it.",
  similar: "Guessed from similar item names. Check it.",
} as const;

// These receipt notes describe an item already filed. A manual-entry suggestion is still pending.
const FILED_NOTES = new Set<string>([REASON.stock, REASON.load, REASON.ingredient, REASON.business, REASON.meal]);

export function categoryReviewReason(match: CategoryDecision): string {
  return !match.reason || FILED_NOTES.has(match.reason) ? categoryDescription(taxonomyEntry(match.key)) : match.reason;
}

function decision(key: TaxonomyKey, confidence: CategoryConfidence, reason: string, source: "item" | "shop" = "item"): CategoryDecision {
  return { key, kind: taxonomyEntry(key).kind, confidence, source, reason };
}

/** LPG for cooking, not vehicle "auto LPG". */
const COOKING_GAS = /\b(?<!auto )(lpg|gasul|solane|prycegas|butane|cooking gas|gas pangluto)\b/;

/** Personal-care lines that are really sanitation: rubbing alcohol, sanitiser, hand wash. */
const SANITATION = /\b(alco|ethyl|isopropyl|sanitiz|sanitis|hand wash|disinfect)/i;

/** Operating costs and assets: business wherever they are bought, whoever buys them. */
const BUSINESS_CLASS_KEY: Partial<Record<ProductClass, TaxonomyKey>> = {
  office_supply: "office_supplies",
  printing: "printing_supplies",
  store_supply: "store_supplies",
  office_equipment: "office_equipment",
  electronics: "electronics",
  appliance: "equipment",
  kitchenware: "equipment",
  furniture: "furniture",
  hardware: "tools",
  fuel: "fuel",
  electricity: "electricity",
  water: "water",
  telecom: "telecom",
  transport: "transport",
  rent: "rent",
  bank_fee: "bank_fees",
  license: "licenses",
  tax: "business_taxes",
  insurance: "insurance",
  advertising: "advertising",
  software: "software",
  professional: "professional_services",
  repair: "repairs",
  salary: "salaries",
  training: "training",
};

export function withoutNegatedPurposes(text: string): string {
  return text.replace(/\b(?:not|never|no|hindi|di|dili) (?:for (?:the )?(?:resale|reselling|staff|employees|team|home|personal use|baking|cooking|production)|for (?:the )?(?:shop|store|kitchen|office|business) use|to resell|pang ?benta|i ?pam ?benta|i ?pang ?baligya|pang ?resell|pang ?resale|pang ?retail|pang ?restock|for retail sale|retail stock|stock for sale|pang live selling|pang ?baligya|paninda|ibaligya|baligya|para sa (?:mga )?(?:staff|empleyado|bahay|balay|pamilya|tindahan|kusina|opisina))\b/g, " ");
}

const HOME_USE = /\b(for home(?! office| delivery| business)|for (?:my |our )?(?:family|household|personal use)|pang ?bahay|personal use|sarili kong|for (?:my|our) (?:kids?|children|daughter|son|wife|husband|mom|dad|parents?)|(?:para sa|sa) (?:mga )?(?:anak|bahay|balay|pamilya)(?: ko)?|(?:personal|household|family) (?:bill|ride|fare|trip|electric|water|utility|clothes|groceries)|ko (?:daily|personal) use|personal na|sariling gamit|sariling (?:bahay|sala|pagkain|hapunan|tanghalian)|(?:bahay|kwarto) ko|ng (?:pamilya|anak)|personal (?:sunscreen|shampoo|soap|toiletries)|(?:lunch|dinner|merienda|meryenda|breakfast) ko)\b/;
const RESALE = /\b(for resale|to resell|for reselling|pang ?benta|i ?pam ?benta|i ?pang ?baligya|para i ?benta|ibenta|i benta|ibebenta|pang ?tinda|pam ?benta|pang ?lako|pang ?baligya|tingi|pang ?resell|pang ?retail|pang ?restock|for retail sale|retail stock|stock for sale|pang live selling|pang ?resale|paninda|ibaligya|baligya)\b/;
const NO_RESALE = /\b(?:not|never|no|hindi|di|dili) (?:for resale|for reselling|to resell|pang ?benta|i ?pam ?benta|i ?pang ?baligya|pang ?resell|pang ?resale|pang ?retail|pang ?restock|for retail sale|retail stock|stock for sale|pang live selling|pang ?baligya|paninda|ibaligya|baligya)\b/;

function purchasePurposes(description: string, cls: ProductClass | null): CategoryDecision[] {
  const text = withoutNegatedPurposes(normaliseItemText(description));
  const choices: CategoryDecision[] = [];
  const food = cls === "staple_food" || cls === "snack_drink" || cls === "restaurant_meal";
  const resale = RESALE.test(text);
  if (HOME_USE.test(text) && !resale) {
    if (/\b(tuition|school fees?|school uniform|enrollment|school supplies)\b/.test(text)) return [decision("education", "low", REASON.personal)];
    if (/\b(electricity|kuryente|electric bill|water bill|utility bill|internet bill|phone bill|monthly bills?)\b/.test(text)) return [decision("personal_bills", "low", REASON.personal)];
    if (/\b(ride|fare|pamasahe|taxi|tricycle|bus ticket|jeep)\b/.test(text)) return [decision("personal_transport", "low", REASON.personal)];
  }
  if (textileInput.test(text) && resale && /\b(?:for production|for sewing|pang ?tahi|to make|for making)\b/.test(text)) {
    return [decision("inventory", "medium", REASON.resale), decision("raw_materials", "medium", REASON.ingredient)];
  }
  if (!cls) {
    if (resale && !HOME_USE.test(text) && !/\b(staff|employees?|shop use|store use|office use|not|hindi|dili)\b/.test(text)
      && /[a-z0-9]/.test(text.replace(RESALE, ""))) choices.push(decision("inventory", "medium", REASON.resale));
    return choices;
  }
  if (resale && (ONLINE_GOODS.has(cls) || cls === "packaging" || cls === "agri_input"
    || cls === "office_equipment" || cls === "furniture" || cls === "printing")) {
    choices.push(decision("inventory", "medium", REASON.resale));
  }
  if (food && /\b(for (?:the )?(staff|employees|team)|(?:staff|employee|team) (?:meal|snack|lunch|dinner|breakfast)s?|para sa (?:mga )?(staff|empleyado|trabahante|kawani|crew)|ng (?:mga )?(staff|empleyado|trabahante|kawani|crew))\b/.test(text)) {
    choices.push(decision("business_meals", "medium", REASON.staff));
  }
  if (HOME_USE.test(text)) {
    if (/\b(dinner|breakfast|merienda|meryenda|lunch|hapunan|tanghalian)\b/.test(text)) {
      choices.push(decision("food_dining", "low", REASON.personal));
    } else if (food) choices.push(decision(cls === "restaurant_meal" ? "food_dining" : "groceries", "low", REASON.groceries));
    if (cls === "cleaning" || cls === "household" || cls === "appliance" || cls === "kitchenware" || cls === "furniture") choices.push(decision("household", "low", REASON.personal));
    if (cls === "electronics" || cls === "office_equipment" || cls === "hardware") choices.push(decision("other_personal", "low", REASON.personal));
    if (cls === "medicine") choices.push(decision("healthcare", "low", REASON.personal));
    if (cls === "personal_care" || cls === "clothing") choices.push(decision(cls, "low", REASON.personal));
  }
  if (food && /\b(for (?:baking|cooking|production|the recipe)|as (?:an )?ingredient|pang ?luto|pang ?timpla|para sa (?:pagluluto|pagluto|pagtimpla))\b/.test(text)) {
    choices.push(decision("raw_materials", "medium", "The description identifies a production ingredient."));
  }
  if (/\b(for (?:the )?(?:store|shop|office|kitchen|business) use|for (?:the )?(?:store|shop|office|kitchen) cleaning|for (?:our|the) (?:office|shop|store|kitchen|break room|workshop|business)|for use in (?:the |our )?(?:shop|office|kitchen|store|business)|para sa (?:tindahan|opisina|kusina|negosyo|shop|store|office|bodega)|gamit (?:sa|ng) (?:negosyo|tindahan|kusina|bodega|opisina)|for work)\b/.test(text)) {
    const operatingKey = BUSINESS_CLASS_KEY[cls];
    if (operatingKey) choices.push(decision(operatingKey, "medium", REASON.businessUse));
    if (cls === "cleaning") choices.push(decision("cleaning_supplies", "medium", REASON.supplies));
    if (cls === "household") choices.push(decision("store_supplies", "medium", REASON.supplies));
  }
  return choices;
}

/**
 * What kind of expense a line names, whatever product or business word it
 * also mentions: "LAUNDRY DELIVERY RIDER FEE" is delivery, not detergent, and
 * "paayos dryer" is a repair, not a dryer. Only unmistakable wording.
 */
const EXPENSE_EVENTS: [RegExp, TaxonomyKey, string][] = [
  [/\b(?:payroll|accounting|bookkeeping|inventory|scheduling|pos|billing) (?:software|app|system subscription|platform subscription)\b/, "software", "The description identifies software used by the business."],
  [/\b(?:loan|financing|mortgage) interest(?: payment| charge| expense)\b|\binterest on (?:a )?(?:business )?loan\b/, "interest", "Interest charged on borrowed funds."],
  [/\b(weekly pay|daily pay|monthly pay|sweldo|sahod|suweldo|arawan|wages?|payroll|kinsenas|13th month|thirteenth month)\b/, "salaries", "Wages for the people who work for you."],
  [/\b(rider fee|delivery fee|delivery charge|shipping fee|courier fee|hauling|panghatid|pahatid|hatid|pamasahe|lalamove|grab express|tricycle|trike fare|jeep fare)\b/, "transport", "Delivery or transport for the business."],
  [/\b\d+ ?kwh\b|\b(electric(ity)? bill|power bill|bayad (sa )?kuryente)\b/, "electricity", "An electricity bill."],
  [/\b(shop rent|stall rent|space rent|monthly rent|rent payment|bayad sa upa|upa sa pwesto|renta sa pwesto)\b/, "rent", "Rent for the business space."],
  [/\b(business permit|mayor s permit|mayors permit|fda lto|sanitary permit|barangay clearance|permit renewal)\b/, "licenses", "A permit or licence for the business."],
  [/\bboost(ed|ing)?\b.{0,40}\b(post|fb|facebook|page)\b|\b(fb|facebook|tiktok|shopee) ads\b/, "advertising", "Paid promotion for the business."],
  [/\b(pang ?linis|panlinis|pang ?sanitize|pang ?disinfect)\b/, "cleaning_supplies", "Bought to clean or disinfect."],
  [/\blpg\b.*\b(refill|karga|pa ?refill)\b|\b(refill|karga)\b.*\blpg\b/, "fuel", "Gas for cooking or running the business."],
  [/\b(repair|repairs|paayos|ipaayos|pagawa|ipagawa|overhaul|rewind|rewinding|service labor|labor charge|labour charge)\b/, "repairs", "A repair or maintenance job."],
];

function expenseEventOf(text: string, cls: ProductClass | null): CategoryDecision | null {
  if (/^(?:loan|mortgage|financing) interest$/.test(text)) return decision("interest", "low", "Check whether this is interest on a business loan.");
  const concept = expenseConcept(text);
  // A maintenance tool needs a separate labor or service cue to count as a repair.
  const tool = cls === "hardware" && !/\b(labou?r|technician|mekaniko|service fee|repair fee|panday)\b/.test(text);
  if (concept && !(tool && concept === "repairs")) return decision(concept, "medium", categoryDescription(taxonomyEntry(concept)));
  for (const [pattern, key, reason] of EXPENSE_EVENTS) if (pattern.test(text)) return decision(key, "medium", reason);
  return null;
}

/** null means no conflict. An empty list means the owner has neither category yet. */
export function conflictingPurposeChoices(
  description: string,
  categories: { id: number; name: string }[],
): CategoryAlternative[] | null {
  if (!/\b(for|to|para|pang|pangbenta|pangbahay|staff|paninda|ibaligya|baligya|gamit|resale|ibenta|tingi|as)\b/i.test(description)) return null;
  const purposes = purchasePurposes(description, productClassOf(description));
  if (purposes.length < 2) return null;
  const choices: CategoryAlternative[] = [];
  for (const { key, reason } of purposes) {
    const match = findExistingCategory(categories, key)
      ?? (key === "cleaning_supplies" ? findExistingCategory(categories, "store_supplies") : null);
    if (match && !choices.some((choice) => choice.categoryId === match.id)) {
      choices.push({ categoryId: match.id, categoryName: match.name, reason });
    }
  }
  return choices.slice(0, 2);
}

export function hasExplicitHomeUse(description: string): boolean {
  const text = withoutNegatedPurposes(normaliseItemText(description));
  const intent = expenseIntent(text.trim());
  return HOME_USE.test(text) || (intent !== null && taxonomyEntry(intent).kind === "personal");
}

/** Ask only when the words support both uses and the owner can pick either category. */
export function uncertainPurposeChoices(
  description: string,
  key: TaxonomyKey,
  categories: { id: number; name: string }[],
  { includeResale = false }: { includeResale?: boolean } = {},
): CategoryAlternative[] | null {
  const cls = productClassOf(description);
  if (purchasePurposes(description, cls).length) return null;
  const choices: [TaxonomyKey, string][] = [];
  if ((key === "raw_materials" || key === "inventory") && textileInput.test(normaliseItemText(description))) {
    choices.push(["raw_materials", "To make or alter products."], ["inventory", "To resell as fabric."]);
  } else if (includeResale && key === "raw_materials" && (cls === "staple_food" || cls === "snack_drink")) {
    choices.push(["inventory", "To sell to customers."], ["raw_materials", "To prepare food or drinks for sale."]);
  } else if ((key === "inventory" || key === "groceries") && (cls === "staple_food" || cls === "snack_drink")) {
    choices.push(["inventory", "To sell to customers."], ["raw_materials", "To prepare food or drinks for sale."],
      ["business_meals", "For staff meals or refreshments."], ["groceries", "For your household."]);
  } else if ((key === "inventory" || key === "cleaning_supplies") && cls === "cleaning") {
    choices.push(["cleaning_supplies", "To clean the business premises or serve customers."],
      ["inventory", "To sell to customers."], ["household", "For cleaning at home."]);
  } else if (key === "inventory" && cls === "personal_care") {
    choices.push(["inventory", "To sell to customers."], ["personal_care", "For personal use."]);
  } else if (key === "inventory" && cls === "telecom") {
    choices.push(["inventory", "To resell prepaid load."], ["telecom", "For the business phone."]);
  } else if (key === "business_meals" && cls === "restaurant_meal") {
    choices.push(["business_meals", "For staff or clients."], ["food_dining", "For a personal meal."]);
  }
  const matches: CategoryAlternative[] = [];
  for (const [candidate, reason] of choices) {
    const match = findExistingCategory(categories, candidate);
    if (match && !matches.some((other) => other.categoryId === match.id)) {
      matches.push({ categoryId: match.id, categoryName: match.name, reason });
    }
    if (matches.length === 2) return matches;
  }
  return null;
}

/** Wording that says a food business bought this to make what it sells. */
const INGREDIENT_USE = /\b(milk|gatas|syrup|sugar|asukal|muscovado|sweetener|creamer|powder|peanuts?|grass jelly|pearls?|sago|tapioca|for brewing|para sa drinks|pang ?(luto|timpla|syrup|add on))\b/;

const ONLINE_GOODS: ReadonlySet<ProductClass> = new Set([
  ...CONSUMER_GOODS, "clothing", "electronics", "kitchenware", "appliance", "office_supply", "household", "hardware",
]);
/** Pack counts ("12PCS", "36PAIRS", "SET X12"), "assorted", and resale or order wording. */
const BULK = /\b(\d+ ?(pcs|pc|s|sets?|pairs?|prs|dozens?|doz|dz|packs?|boxes|bundles?)|x ?\d+|assorted|asstd|restock|resell|pang ?resell|pang ?benta|for orders|para sa orders|listings?|live selling|wholesale)\b/;

function specialtyUse(cls: ProductClass, text: string, specialty: BusinessUse["specialty"]): CategoryDecision | null {
  if (specialty === "laundry" && cls === "cleaning") return decision("cleaning_supplies", "medium", REASON.supplies);
  // A salon or barbershop uses its personal-care products and disposables on clients.
  if (specialty === "salon" && !/\b(tooth|deodorant|napkins?|diapers?|pads?|vitamins?)/.test(text)
    && (cls === "personal_care" || cls === "household" || cls === "store_supply"
    || (cls === "packaging" && /\b(gloves?|shower caps?|liners?|caps?|towels?|cotton)\b/.test(text))
    || (cls === "clothing" && /\b(shower caps?|capes?|aprons?|disposable)\b/.test(text)))) {
    return decision("store_supplies", "medium", REASON.supplies);
  }
  // A printing shop's paper, vinyl, cards and tarpaulin go into the jobs it sells.
  if (specialty === "printing" && (cls === "advertising"
    || (cls === "office_supply" && /\b(paper|\d*reams?|\d*gsm|vinyl|sticker|cards?|board|chipboard|photo|laminat|tarp)/.test(text)))) {
    return decision("printing_supplies", "medium", REASON.supplies);
  }
  // A tailor's fabric, thread, zippers and buttons go into the garments it sells.
  if (specialty === "tailoring" && cls === "clothing" && !/\b(uniform|apron)\b/.test(text)) {
    return decision("raw_materials", "medium", REASON.ingredient);
  }
  if (specialty === "car_wash" && (cls === "cleaning" || cls === "personal_care")) {
    return decision("cleaning_supplies", "medium", REASON.supplies);
  }
  if (specialty === "car_wash" && cls === "household") return decision("store_supplies", "medium", REASON.supplies);
  // A refilling station's source water is what it treats and sells; its water bill is not.
  if (specialty === "water_refilling" && cls === "water" && !/\b(bill|bayad|maynilad|manila water|district)/.test(text)) {
    return decision("raw_materials", "medium", REASON.ingredient);
  }
  if (specialty === "water_refilling" && (cls === "kitchenware" || cls === "snack_drink") && /\b(gallon|galon|bottles?|btl|caps?|seals?)\b/.test(text)) {
    return decision("packaging_materials", "medium", REASON.packaging);
  }
  // Ice that keeps meat cold on the counter is a shop supply, not stock.
  if (specialty === "meat_shop" && /\b(ice|yelo)\b/.test(text)) return decision("store_supplies", "medium", REASON.supplies);
  if (specialty === "pharmacy" && cls === "medicine") {
    return decision("inventory", "medium", REASON.merchandise);
  }
  if ((specialty === "appliances" && cls === "appliance")
    || (specialty === "electronics" && cls === "electronics")
    || (specialty === "clothing" && cls === "clothing") || (specialty === "hardware" && cls === "hardware")
    || (specialty === "school_supplies" && (cls === "office_supply" || cls === "school"))
    || (specialty === "agri_supply" && cls === "agri_input")) {
    return decision("inventory", "medium", REASON.merchandise);
  }
  return null;
}

function decideForClass(
  cls: ProductClass,
  line: CategorisableLine,
  profile: BusinessUse,
  restock: boolean,
  stocked: boolean,
  wholesale: boolean,
): CategoryDecision | null {
  const text = normaliseItemText(line.name);
  const special = specialtyUse(cls, text, profile.specialty);
  if (special && !stocked) return special;
  // An online seller buying goods by the dozen, or saying they are for orders, is buying stock.
  if (profile.specialty === "online" && ONLINE_GOODS.has(cls) && BULK.test(text)) {
    return decision("inventory", "medium", REASON.merchandise);
  }
  const business = profile.context;
  if (CONSUMER_GOODS.has(cls)) {
    if (business === "reseller" || stocked) {
      if (NOT_SHELF_GOODS.test(text)) return null;
      if (restock) return decision("inventory", "medium", REASON.stock);
      if (business === "reseller" && wholesale) return decision("inventory", "medium", REASON.supplier);
      if (business === "reseller" && (line.quantity ?? 1) >= 6) {
        return decision("inventory", "medium", "The quantity suggests stock for resale.");
      }
      return decision("inventory", "low", REASON.stockSingle);
    }
    // Bin bags keep a shop clean, whatever kind of shop it is.
    if (cls === "household" && /\b(trash|garbage) bags?\b/.test(text)) {
      return decision("cleaning_supplies", "medium", REASON.business);
    }
    if (business === "food") {
      if (cls === "staple_food" || (cls === "snack_drink" && INGREDIENT_USE.test(text))) return decision("raw_materials", "medium", REASON.ingredient);
      if (cls === "snack_drink" || cls === "alcohol_tobacco") {
        return decision("inventory", (line.quantity ?? 1) >= 6 || restock ? "medium" : "low", REASON.stockSingle);
      }
      if (cls === "cleaning") return decision("cleaning_supplies", "medium", REASON.business);
      if (cls === "household") return decision("store_supplies", "low", REASON.business);
      // Alcohol and sanitiser keep a food business's kitchen clean; soap and lotion do not.
      if (cls === "personal_care" && SANITATION.test(line.name)) return decision("cleaning_supplies", "low", REASON.business);
    }
    if (cls === "cleaning") return decision("cleaning_supplies", "low", REASON.business);
    if (cls === "personal_care") return decision("personal_care", "low", REASON.personal);
    if (cls === "medicine") return decision("healthcare", "low", REASON.personal);
    if (cls === "household") return decision("household", "low", REASON.personal);
    return decision("groceries", "low", REASON.groceries);
  }

  if (cls === "packaging") {
    if (business === "reseller" && restock && profile.specialty !== "online"
      && !/\b(courier pouch|shipping pouch|mailer bag|bubble wrap|packing tape|packaging tape)/.test(text)) {
      return decision("inventory", "medium", REASON.stock);
    }
    return decision("packaging_materials", "medium", REASON.packaging);
  }
  if (cls === "agri_input") {
    if (business === "reseller" && restock) return decision("inventory", "medium", REASON.stock);
    return decision("raw_materials", business === "agriculture" ? "medium" : "low", REASON.ingredient);
  }
  if (cls === "telecom" && business === "reseller" && /\bload\b/i.test(line.name)
    && !/\b(business phone|pang ?(order|call|text)|sariling)\b/.test(text)) {
    // Load is stock on a sari-sari store's shelf, not its own phone bill.
    return decision("inventory", "low", REASON.load);
  }
  // "milk ulit, malakas ang latte": a café restocking what goes into its drinks.
  if (cls === "restaurant_meal" && business === "food" && INGREDIENT_USE.test(text)) {
    return decision("raw_materials", "medium", REASON.ingredient);
  }
  if (cls === "restaurant_meal") return decision("business_meals", "low", REASON.meal);
  if (cls === "clothing") return decision("clothing", "low", REASON.personal);
  if (cls === "school") return decision("education", "low", REASON.personal);
  if (cls === "entertainment") return decision("entertainment", "low", REASON.personal);

  // Till rolls run the counter; only a printing shop turns paper into what it sells.
  if (cls === "printing" && profile.specialty !== "printing" && /\b(thermal|receipt|pos)\b/.test(text)) {
    return decision("store_supplies", "medium", REASON.supplies);
  }
  const key = BUSINESS_CLASS_KEY[cls];
  if (!key) return decision("other_operating", "low", REASON.business);
  const reseller = business === "reseller" && restock && (cls === "office_supply" || cls === "hardware");
  return reseller ? decision("inventory", "low", REASON.stock) : decision(key, "medium", REASON.business);
}

/** A line whose own words said nothing: what the shop it came from suggests, at best "low". */
function decideFromVendor(
  vendor: VendorType | null,
  business: BusinessContext,
  restock: boolean,
): CategoryDecision | null {
  if (restock && business === "reseller") return decision("inventory", "low", REASON.stock, "shop");
  switch (vendor) {
    case "fuel_station": return decision("fuel", "low", REASON.shop, "shop");
    case "electric_utility": return decision("electricity", "medium", REASON.shop, "shop");
    case "water_utility": return decision("water", "medium", REASON.shop, "shop");
    case "telecom": return decision("telecom", "medium", REASON.shop, "shop");
    case "hardware": return decision("tools", "low", REASON.shop, "shop");
    case "bookstore": return decision("office_supplies", "low", REASON.shop, "shop");
    case "electronics_store": return decision("electronics", "low", REASON.shop, "shop");
    case "restaurant": return decision("business_meals", "low", REASON.meal, "shop");
    case "pharmacy": return business === "reseller" ? decision("inventory", "low", REASON.stock, "shop") : decision("healthcare", "low", REASON.personal, "shop");
    case "supermarket":
      if (business === "reseller") return decision("inventory", "low", REASON.stockSingle, "shop");
      if (business === "food") return decision("raw_materials", "low", REASON.ingredient, "shop");
      return decision("groceries", "low", REASON.groceries, "shop");
    default: return null;
  }
}

// Counters, readings and loyalty totals often appear next to a strongly suggestive vendor.
function isReceiptMetadata(words: string): boolean {
  if (/\b(?:fees?|charges?|repair|refill|replacement|installation|processing|renewal|printing|services?|rent|penalty|labor|labour)\b/.test(words)) return false;
  if (/\b(?:printer|copier|photocopier|scanner|machine|appliance|equipment|device)\b/.test(words)
    && /\b(?:serial (?:no|number)|asset (?:id|tag)|meter (?:reading|count)|(?:page|copy|print|cycle) (?:count|counter|total)|counter reading|test page|status report)\b/.test(words)) return true;
  const label = words.replace(/(?: (?:p|php))? (?:\d+ )*\d+(?: ?(?:km|kms|kwh|liters?|l|pts?|points?|items?|pcs))?$/, "");
  if (/^(?:pump|lane|register|cash register|counter|till|shift|terminal|island|nozzle|machine|queue|ticket|table|room|station|store|branch|pos|pump island|vehicle|vehicle plate|plate|driver|employee|member|membership|loyalty|cardholder|cashier|operator|patient|student|guest|customer|client|account|meter|reference|trace|batch|transaction|invoice|order|waybill|tracking|booking|parcel|delivery)(?: (?:id|code|number|no|ref|reference|plate|num|sequence|seq))? (?:[a-z]{1,5} )?[a-z0-9-]*\d[a-z0-9-]*(?: \d+)?$/.test(words)) return true;
  if (/^(?:(?:gcash|maya|transfer|payment|bank|instapay|pesonet|cashier|online|ewallet|credit card|debit card|transaction|authorization|pos) )?(?:ref|reference|trace|approval|auth|confirmation|transaction|txn|trans)(?: (?:id|code|number|no|ref))? [a-z0-9 ]*\d[a-z0-9 ]*$/.test(words)) return true;
  if (/^(?:(?:previous|prev|last|current|new|present|opening|closing) )?(?:odometer|mileage|meter|electric meter|water meter|odo)(?: (?:reading|readings|read|km))?$/.test(label)) return true;
  if (/^(?:(?:loyalty|reward|rewards|membership|card|bonus|total|available|remaining|earned|redeemed|points) )?(?:points?|pts?)(?: (?:earned|awarded|redeemed|balance|available|used|this|on|transaction|sale|purchase|today|total|remaining|from))*$/.test(label)) return true;
  if (/^(?:(?:previous|prev|current|opening|remaining|closing|total|outstanding|wallet|card|new|cash|available|unpaid|running|prior) )?balance(?: (?:due|forward|forwarded|brought forward|carried forward|as of|bf))?$/.test(label)) return true;
  if (/^(?:(?:total|less|promo|member|loyalty|senior|senior citizen|pwd|item|special|cash|vat) )?(?:discount|disc|savings|rebate)(?: (?:total|amount|applied|availed))?$/.test(label)) return true;
  if (/^(?:reprint of receipt|receipt reprint|duplicate copy|reprint|copy only|end of receipt|end of transaction|thank you(?: for (?:shopping|your purchase|shopping with us))?|please come again|salamat po|no return no exchange)$/.test(words)) return true;
  return /^(?:timbang (?:sa|ng) (?:ani|harvest)|(?:harvest|yield|output|production) (?:total|weight|count)|(?:ibinalik|giuli|uli|binalik|returned) (?:ng|sa|by|to) (?:customer|buyer|client|supplier)|(?:returned|empty) container count)\b/.test(words);
}

function isLedgerNote(words: string): boolean {
  if (/\b(fees?|charges?|commission|interest|penalty|expense|cost|processing|service charge|payment for)\b/.test(words)) return false;
  const label = words.replace(/(?: (?:p|php))? ?\d+(?: \d+)?$/, "").trim();
  return /^(?:(?:gcash|maya|cash|bank|instapay|pesonet|wallet) )?(?:cash in|cash out|cash advance|withdrawal|transfer to own account|transfer between accounts|payment received|money received|refund received|collection|collections)$/.test(label)
    || /^(?:(?:opening|closing|beginning|ending|remaining|previous|current|available|running|cash|bank) (?:balance|stock|inventory)|cash on hand|stock on hand|balance brought forward|balance carried forward)$/.test(label)
    || /^(?:sales revenue|(?:daily|gross|net|total|cash|credit) sales|sales (?:proceeds|collection|income)|service income|customer (?:refund|deposit|payment)|reimbursement received|payment received from .+|owner s capital|capital injection|loan principal repayment)$/.test(label)
    || /^(?:paid (?:by|via|in|using)|payment (?:by|via|method)) (?:cash|card|credit card|debit card|bank transfer|gcash|maya|check|cheque|qr|e wallet)$/.test(label)
    || /^(?:void(?:ed)? (?:sale|transaction|order|receipt)|(?:order|transaction|sale) (?:void|voided|cancelled|canceled|reversed|refunded)|refund issued)$/.test(label)
    || /^(?:change(?: due)?|loyalty points|points (?:earned|redeemed|balance)|total (?:items?|quantity|qty|savings|amount|vat|discounts?|due)|vat(?:able sales| exempt sales)?|cash tendered|amount (?:due|paid|tendered))$/.test(label);
}

/** Totals and transaction identifiers can look like products, especially "REF" (refrigerator). */
export function isNonPurchaseLine(description: string): boolean {
  const text = description.trim();
  if (!text) return true;
  const words = normaliseItemText(text).trim();
  if (isLedgerNote(words) || isReceiptMetadata(words)) return true;
  if (/^(?:workshop |shop |office )?(?:tools?|equipment|machinery|hardware) (?:log|checklist|sign ?out|checked (?:in|out)|loaned to [a-z]+)$/.test(words)) return true;
  if (/^(?:not valid for (?:input )?tax claim|vatable sales(?: net of tax)?|total sales? inclusive of vat|no warranty for .+)$/.test(words)) return true;
  if (/^(?:training mode(?: no sale)?|no sale|points (?:earned|redeemed) this visit|resibo para sa (?:mamimili|customer)|free wi ?fi for (?:members|guests|customers)|(?:claim|queue) (?:stub|ticket) \d+|(?:received|processed|prepared|approved|packed|encoded|inspected) by(?: [a-z]+){0,4}|\w+ on duty(?: [a-z]+){0,3}|sukat (?:ng|sa) \w+ \d+ x \d+ (?:cm|mm|in))$/.test(words)) return true;
  if (/^(?:total (?:no|number) of (?:items|pieces|units) \d+|order (?:no |number )?\d+ (?:dine in|take ?out|pickup|delivery)|warranty void if .+|next (?:appointment|visit|schedule) \d[\w ]*|sukat sa \w+ \d+(?: \d+)? (?:inches|in|cm))$/.test(words)) return true;
  if (/^(?:cashier|customer|sold to|served by|received by|approved by|prepared by|checked by|printed by|attendant)\s*[:#]\s*.+$/i.test(text)) return true;
  if (/^(?:sales invoice|delivery receipt|payment reference|transaction ref|bank transfer reference|invoice number|receipt number|tracking number|auth code|reference code|ref no|trace no|transaction number|approval code|order id|terminal id|merchant id|serial number)\b(?: (?:no|id|number))?(?: [a-z0-9]+){0,3}$/.test(words)
    && !/\b(paper|rolls?|printer|booklets?|printing|forms?|fees?|charges?)\b/.test(words)) return true;
  if (/^(?:acct|account|transaction|txn|pos terminal|card|bank|customer|reference|merchant|invoice|order|receipt|batch) (?:id|number|no|code|ref|reference|ending|ending in|number ending in)? ?(?:[a-z]{1,4} )?[x0-9 ]*\d$/.test(words)) return true;
  if (/^(?:please pay exact amount|cashier copy|payment successful|payment method|mode of payment|cash sales|sales total|daily sales|net sales|amount collected|collection received|cash collected|cash received|money received|change returned|total collected|amount tendered|paid in full|refund received|bank balance|cash on hand|cash balance|carry forward|outstanding balance|petty cash replenishment)$/.test(words)) return true;
  if (!/\b(fee|fees|charge|charges|commission|interest|penalty|expense|cost|processing|service)\b/.test(words)) {
    if (/^(?:(?:cod|cash on delivery|sales|customer|client|daily) (?:remittance|collections?|payments? received)|(?:return|refund) (?:of |ng )?(?:cash |staff |employee )?advance|(?:trust (?:account|fund)|cash|savings|bank|security) deposit|(?:enrollment|sales?|loan|tuition|insurance) proceeds|(?:money |funds? )?(?:transfer|withdrawal|deposit) (?:to|from) (?:own|business|personal|savings|checking) account)\b/.test(words)) return true;
    if (/^bayad ni \w+ sa (?:pag ?ayo|pag ?repair|pag ?ayos)\b/.test(words)) return false;
    if (/^(?:balance|sukat|appointment|schedule|booking|bayad) (?:ni|of|from) \w+/.test(words) || /\b(?:nakolekta na|payment received|bayad na ni|collected from customer)\b/.test(words)) return true;
    if (/^[a-z]+(?: [a-z]+){0,2} \d{1,2}(?: \d\d)? ?(?:am|pm)$/.test(words)
      && !/\b(meal|lunch|breakfast|dinner|fare|delivery|transport|taxi|food|merienda|snack|overtime)\b/.test(words)) return true;
    if (/\b(?:grooming appointment|consultation|appointment|pickup time|pick up time|reservation|booking|schedule)\b.*\b\d{1,2}(?: \d\d)? ?(?:am|pm)$/.test(words)) return true;
  }
  return /^(?:cash (?:in|out|withdrawal|deposit|advance repayment)|(?:opening|closing|beginning|previous|ending|running|carried forward) balance|balance (?:forward|brought forward)|owner['’]?s? (?:draw|withdrawal|contribution|capital)|loan (?:proceeds|principal|disbursement)|capital contribution|stock transfer|(?:bank |funds? |internal |account )?transfer between accounts|deposit to (?:business|bank|savings) account|payment received|sales proceeds|change fund|not for resale)[\s.]*$/i.test(text)
    || /^(?:others?|unknown|n\/?a|unspecified|none|no details|no item|(?:misc(?:ellaneous)?|unknown|other|general|unnamed|unidentified) (?:item|product|purchase|expense|goods?)s?|for resale|to resell|pang ?benta|for personal use|for (?:staff|home|store use|shop use)|customer copy|merchant copy|official receipt|thank you|no description|not applicable|uncategori[sz]ed|[-.\s\d,]+)$/i.test(text)
    || /^(?:tin|vat reg(?:istered)? tin|tax id|vat reg|card no|invoice no|reference no|serial no|transaction id)\b[\s:#.-]*[\d*x./ -]*$/i.test(text)
    || /^(?:(?:php|₱)\s*[\d.,]+|\d{1,4}[-/:]\d{1,2}(?:[-/:]\d{1,4})?(?:\s*[ap]m)?)$/i.test(text)
    || /^(?:cashier|terminal|account|card|customer|merchant|pos|branch|batch|approval|auth)(?:\s*(?:id|number|no\.?|code|#))?\s*[:#-]?\s*[\d*x.-]*$/i.test(text)
    || /^(?:vat[- ]?exempt sales|zero[- ]rated sales|total (?:vat|discount|due|sales)|vat amount|amount (?:due|paid)|cash (?:payment|received)|balance due|change|vatable amount|net of vat|less vat|discount)\s*[:#-]?\s*(?:php|₱)?\s*[\d.,-]*$/i.test(text)
    || /^(?:sub\s*total|grand total|total(?: items?| amount)?|change(?: due)?|vatable sales|cash tendered)\s*[:#-]?\s*[\d.,]*$/i.test(text)
    || /^(?:ref(?:erence)?|invoice|receipt|sku|(?:unknown )?item(?: code)?|barcode|product code|serial|order|transaction|txn|o\.?r\.?)(?=[\s:#.\d-])\s*(?:no\.?|number|id|#)?[\s:#.-]*[\w./-]*\d[\w./-]*$/i.test(text);
}

/**
 * Decides a category for every line of one receipt, or null for a line
 * nothing on the receipt explains — that line stays Uncategorized for the
 * owner, which is better than a confident-looking guess.
 */
export function categoriseReceiptLines(lines: CategorisableLine[], context: ReceiptContext): (CategoryDecision | null)[] {
  const profile = businessUseOf(context.businessType);
  const vendor = vendorTypeOf(context.vendor);
  const supplier = businessText(context.vendor ?? "");
  const wholesale = /\b(wholesale(?:r|rs)?|distributors?|cash and carry|food depot|grocery depot|bulk suppliers?)\b/.test(supplier);
  const read = lines.map((line) => isNonPurchaseLine(line.name) ? null : classify(line.name));
  const classes = read.map((line) => line?.cls ?? null);
  // Judged on what the vocabulary read: a guess below must not turn the rest of the receipt into stock.
  const restock = isRestock(classes, lines);
  // The vocabulary and the trained model file LPG under fuel; a cooking-gas line has its own category.
  return lines.map((line, index): CategoryDecision | null => {
    const result = decide(line, index);
    return result?.key === "fuel" && COOKING_GAS.test(normaliseItemText(line.name))
      ? { ...result, key: "cooking_gas", reason: result.reason === categoryDescription(taxonomyEntry("fuel")) ? categoryDescription(taxonomyEntry("cooking_gas")) : result.reason }
      : result;
  });
  function decide(line: CategorisableLine, index: number): CategoryDecision | null {
    if (!read[index]) return null;
    const text = withoutNegatedPurposes(normaliseItemText(line.name));
    const home = HOME_USE.test(text);
    const explicitUse = home || RESALE.test(text);
    const intent = expenseIntent(text.trim());
    if (intent && purchasePurposes(line.name, classes[index] ?? null).length < 2) {
      const entry = taxonomyEntry(intent);
      return decision(intent, entry.kind === "personal" ? "low" : "medium", categoryDescription(entry));
    }
    const event = explicitUse ? null : expenseEventOf(text.trim(), classes[index] ?? null);
    if (event) return event;
    // A meal line at a restaurant rarely names itself ("C1 2PC"); the shop does.
    const vague = /^(?:supplies|items?|assorted|various|misc|goods|purchase|general|order|product|service|others?) $/.test(text);
    const fromShop = classes[index] || explicitUse || vague ? null : decideFromVendor(vendor, profile.context, restock);
    // Failing both, the class of the most similar known line, if one is close and clear.
    const guessed = classes[index] || fromShop || explicitUse || vague ? null : neighbourClassOf(line.name);
    const known = classes[index] ?? guessed;
    const purposes = purchasePurposes(line.name, known ?? null);
    if (purposes.length > 1) return null;
    if (home && purposes[0]?.key === "inventory") return null;
    if (purposes.length === 1) {
      const selected = purposes[0]!;
      if (guessed && selected.key !== "inventory") {
        return { ...selected, confidence: "low" as const, reason: REASON.similar, guessed: true as const };
      }
      return selected;
    }
    if (home) {
      if (/\b(merienda|meryenda|dinner|lunch|breakfast|meal|hapunan|tanghalian)\b/.test(text)) return decision("food_dining", "low", REASON.personal);
      if (/\b(groceries|grocery|palengke)\b/.test(text)) return decision("groceries", "low", REASON.groceries);
      if (/\b(unan|pillow|bedding|bedsheet|kumot)\b/.test(text)) return decision("household", "low", REASON.personal);
      if (/\b(shampoo|toiletries|sunscreen|conditioner)\b/.test(text)) return decision("personal_care", "low", REASON.personal);
      return null;
    }
    const use = productUse(text.trim(), profile, supplier.trim());
    if (use && !(use.key === "inventory" && NO_RESALE.test(normaliseItemText(line.name)))) {
      return decision(use.key, use.confidence, categoryDescription(taxonomyEntry(use.key)));
    }
    const supplied = supplierConcept(text, supplier, profile.context);
    if (supplied && (!classes[index] || supplied === "telecom" || supplied === "packaging_materials"
        || (supplied === "raw_materials" && (known === "staple_food" || known === "snack_drink" || known === "restaurant_meal")))) {
      return decision(supplied, "medium", categoryDescription(taxonomyEntry(supplied)));
    }
    const supply = supplyConcept(text, profile);
    if (supply) return decision(supply, "medium", categoryDescription(taxonomyEntry(supply)));
    const cls = vendor === "restaurant" && (known === "staple_food" || known === "snack_drink")
      ? "restaurant_meal"
      : known;
    const stocked = cls && (context.stocksGoods === true || (context.stocksGoods && context.stocksGoods.has(cls)));
    const decided = cls ? decideForClass(cls, line, profile, restock, !!stocked, wholesale) : null;
    if (!explicitUse && !stocked && !vague && !restock && profile.context !== "unknown" && vendor !== "restaurant"
      && !/\b(?:not|hindi|di|dili|never|wala|no)\b/.test(normaliseItemText(line.name))) {
      const model = categoryFromMeaning(text, profile, supplier);
      const different = model && decided && model.key !== decided.key;
      if (different && decided.confidence === "medium" && !guessed && model.confidence === "medium" && model.share >= 0.9) {
        return { ...decided, confidence: "low", semantic: true, competingKey: model.key,
          reason: "The item and its likely use point to different categories. Check which fits." };
      }
      if (model && (!decided || guessed || (different && model.confidence === "medium" && decided.confidence === "low"))) {
        return { ...decision(model.key, model.confidence, "Similar purchases suggest this category. Check how you will use the item."), semantic: true };
      }
    }
    if (cls) {
      if (!decided || (decided.key === "inventory" && NO_RESALE.test(normaliseItemText(line.name)))) return null;
      if (guessed) return { ...decided, confidence: "low" as const, reason: REASON.similar, guessed: true as const };
      return read[index]!.tolerant && decided.confidence === "medium"
        ? { ...decided, confidence: "low" as const, reason: REASON.misread }
        : decided;
    }
    return fromShop;
  }
}
