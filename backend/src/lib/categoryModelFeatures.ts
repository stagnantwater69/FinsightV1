import type { businessUseOf } from "./itemCategoriser";

type Profile = ReturnType<typeof businessUseOf>;

// Aliases share a feature. The model learns its weight separately for each spending category.
const concepts: Record<string, string> = {
  dairy: "milk|dairy|gatas|creamer|evaporada|barista blend|barista base|full cream|oat drink|ube creamer|latte base|fresh cream|whipping cream|buttermilk|yogurt|yoghurt|cheese|keso",
  crops: "fruit|fresh produce|gulay|utan|prutas|vegetables|abukado|avocado|ginger|luya|garlic|bawang|sibuyas|sili|chili|labuyo|coconut|lubi|niyog|mango|mangga|banana|saging|lemon|calamansi|kamatis|lettuce|carrot|potato|patatas|beans|talong|repolyo|cabbage|watermelon",
  staples: "rice|bigas|bugas|palay|grains|grain|corn|mais|malagkit|galapong|harina|flour|yeast|sugar|asukal|salt|asin|vinegar|suka|langgaw|oats|soy|toyo|sauce|spices|patis|noodle|noodles|pasta|oil for cooking|margarine",
  protein: "meat|karne|beef|pork|baboy|manok|chicken|isda|fish|fillet|seafood|shrimp|hipon|bangus|tilapia|egg|itlog|squid|sausage|ham|boneless|frozen",
  recipe: "flavor|flavour|topping|syrup|powder|cocoa|cacao|chocolate|vanilla|matcha|tapioca|espresso|arabica|robusta|coffee|kape|tea|tsaa|milk tea|cinnamon|bread crumbs|chocolate chips|nata de coco|pandan|pearl|sago|butter|mocha|puree|jam|jelly|premix|baking mix|cake mix|icing",
  prep: "for baking|panghalo|pangsahog|pangluto|pangprito|sahog|ihalo|itimpla|itoppings|for cooking|for brewing|pang timpla|pang shake|pang juice|para sa timpla|para iluto|for the recipe|for smoothies|pang marinade|iprito|kinagis|sawsawan",
  pack: "wrap|wrapping|carton|karton|kahon|sako|sack|cup|lid|takip|pouch|clamshell|tub|food container|mailer|paper bag|carry bag|paper bowl|plastic bag|plastic labo|supot|paper box|pizza box|flat bottom bag|plastic bottle|bubble wrap|cling film|sealing film|heat shrink|bottle cap|straw|gift box|kraft box|sleeve|sando bag|ziplock|zip lock|poly mailer|cake box|polybag|poly bag",
  wrapping: "pangbalot|pambalot|balot|putos|pangputos|pangpack|pang pack|packing|packaging|pang ship|pangship|ipambalot|takeout|take out|take away|for packing|to pack|ipangputos|pangsulod|pangpadala",
  useUp: "disposable|single use|tissue|paper towel|gloves|glove|napkin|hairnet|mask|alcohol swab|cotton ball|apron|washcloth|skewer|toothpick|bib|cotton roll",
  sanitize: "detergent|dishwashing|disinfectant|disinfect|bleach|cleanser|cleaner|sanitizer|sanitiser|degreaser|toilet cleaner|mop|broom|trash bag|garbage bag|zonrox|panglinis|panglimpyo|panghugas|panlinis|panglaba|walis|laundry soap|fabcon|floor wax",
  garment: "fabric|tela|cloth|katsa|garter|yarn|thread|sinulid|zipper|button|butones|cotton|denim|maong|jersey|lining|ribbon|lace|elastic|rayon|tulle|embroidery floss|flannel|leather|canvas|linen|woven|polyester|by the yard",
  input: "lumber|kahoy|plank|timber|bamboo|kawayan|rattan|veneer|plywood|abaca|steel|welding rod|sand|gravel|cement|wire|tube|resin|wax|wick|pigment|dye|fragrance oil|beads|bead|clay|charcoal|sheet metal|mahogany|board feet|per meter|per yard|per metro|roll of",
  farm: "seed|seedling|binhi|punla|fertilizer|pataba|abono|urea|compost|feed|pellet|finisher|grower mash|fingerling|fry feed|substrate|spawn|peat|potting mix|pesticide|insecticide|patuka|pakain|semilya|sisiw|broiler",
  manufacture: "panggawa|gagawing|para gawing|for assembly|pangtahi|itatahi|for production|to make|for making|ihahalo|pangkulay|pang frame|para ikabit|pangbuo|ipanghimo|panghimo|for fabrication|ikabit|ipatahi",
  stocked: "resale|resell|retail display|for sale|ibebenta|ibenta|pam benta|pangbenta|paninda|baligya|ibaligya|ipamaligya|ipangbaligya|tinda|restock|pambenta|pangbaligya|ipangbenta|pang tinda|pangtinda|repack|paorder|orders ng suki|suki|wholesale|bentahan|preorder|pre order|pang display|for buyers|for retail",
  counter: "cashier|cash register|front desk|reception|shop use|office use|stall use|sa tindahan|sa opisina|for the shop|gamit sa|for office|for work|sa pwesto|gamiton sa|para sa tindahan",
  machine: "machine|makina|motorized|industrial|grinder|mixer|press|oven|compressor|aircon|air conditioner|dryer|sealer|freezer|refrigerator|stove|cooler|chiller|pump|drill press|vacuum machine|vacuum cleaner|dispenser|generator|burner|cooker|grill|scaler|fryer|blender",
  instrument: "pliers|scissors|gunting|blade|cutter|hammer|martilyo|screwdriver|drill bit|wrench|spanner|vise grip|clamp|lagari|handsaw|hand saw|scraper|spatula|knife|kutsilyo|tongs|measuring tape|tweezer|tool kit|soldering iron",
  fixtures: "chair|upuan|silya|table|mesa|lamisa|cabinet|shelf|shelving|estante|desk|rack|stool|bench|sofa|locker|filing cabinet|showcase",
  gadgets: "laptop|notebook computer|handset|cellphone|phone|smartphone|tablet|android|ipad|camera|webcam|monitor|headset|microphone|ssd|power bank|earphone|earbud|bluetooth|charger|router|keyboard|mouse|thinkpad|redmi",
  stationary: "stationery|stapler|marker|ballpen|notebook|record book|columnar|ledger|logbook|receipt book|envelope|folder|pen|paper clip|staple wire|bond paper|office form|cash book",
  print: "printing|printer|ink|toner|cartridge|photo paper|tarpaulin|vinyl|plotter|thermal paper|gsm|inkjet|ream|sublimation|receipt roll|refill ink",
  labour: "repair|repairs|fix|labor|labour|paayos|pagawa|pag ayo|paayo|gipaayo|pinaayos|maintenance|pina repair|service charge|servicing|technician|mechanic|mekaniko|tubero|rewiring|installation|kumpuni|kinumpuni|pag aayos|pinalitan|pinapalitan|troubleshooting|pag ilis|gipa ilis",
  broken: "broken|damaged|leak|leaking|guba|naguba|sira|sirang|nasira|nagtulo|clogged|nabali|replacement|tulo|unclog",
  travel: "fare|pamasahe|pasahe|plete|plite|bus|taxi|grab|habal|habal2|trike|jeep|motortaxi|angkas|move it|biyahe|pauli|pauwi",
  shipping: "courier|freight|delivery|shipping|hauling|rider|logistics|truck rental|transport|hatid|paghatod|pagpadala|padala|hakot|lalamove|j t|parcel|cargo|lipat",
  pump: "diesel|gasolina|gasoline|krudo|unleaded|petrol|lpg|gasul|cooking gas|fuel|refuel|pakarga",
  electricity: "electric bill|kuryente|kurente|koryente|suga|electricity|power bill|kwh|meralco|veco|cebeco",
  water: "water supply|water bill|tubig|water district|water charge|mcwd|maynilad|water consumption",
  connectivity: "load|postpaid|prepaid|broadband|internet|fiber|wifi|wi fi|landline|data plan|data promo|mobile data|pldt|converge|globe|surf promo",
  rent: "rent|rental|lease|upa|arkila|abang|abangan|uupahan|inarkila|paupahan|arkilahan|renta|inuupahan|puwesto|pwesto",
  subscription: "subscription|software|monthly plan|cloud|saas|hosting|domain|license key|storage plan|pro account|annual plan|canva|microsoft|adobe|google workspace|shopify|antivirus|backup storage",
  promotion: "promo|sponsor|sponsored|boost|boosted|social media|advertising|ad|ads|campaign|listing|promote|banner|flyer|signage|signboard|poster|billboard|facebook|instagram|tiktok|paid post|exhibitor",
  wage: "sahod|sweldo|suweldo|suhol|pay|payroll|salary|wage|overtime|pasahod|arawan|kinsenas|allowance|shift|pagbantay|13th month|per day",
  benefit: "sss|pag ibig|philhealth|employer|contribution|employer share|employee share",
  professional: "retainer|consultant|professional fee|pf|auditor|lawyer|notary|notarization|legal|contract review|attorney|cpa|bookkeeper|consultation fee|accountant|consultancy",
  banking: "transfer fee|withdrawal|remittance|bank fee|bank charge|cash out|cash in|transaction fee|processing fee|service fee|instapay|pesonet|checking account|charge on|commission|payment gateway|interbank",
  authorization: "permit|registration|license|licence|licensure|barangay clearance|rehistro|lisensya|business clearance|dti|mayor s permit",
  insurance: "insurance|policy|premium|coverage|comprehensive cover|liability cover",
  fiscal: "tax|buwis|vat payment|bir|percentage tax|withholding tax|income tax",
  workshop: "seminar|webinar|course|training|workshop fee|enrollment|masterclass|certification|skills course",
  meal: "lunch|paniudto|tanghalian|breakfast|almusal|pamahaw|dinner|hapunan|panihapon|meal|kaon|snack|merienda|meryenda|brunch|refreshment|supper|dine in|pakain",
  people: "staff|team|crew|employee|empleyado|helper|tindera|tauhan|workers|worker|kawani|trabahante|personnel|nagtatrabaho|office staff",
  company: "supplier|client|meeting|kauban|customer|buyer|partner|delivery team|customer order|shop owner",
  household: "family|pamilya|asawa|misis|mama|papa|anak|daughter|son|kids|kuya|ate|bana|nanay|tatay|parents|wife|husband|for home|at home|pangbahay|sa bahay|sa balay|sa amoa|sarili|sariling|personal|for myself",
  own: "ko|nako|ako|akong|kong|for my|namin|namo|aming|among",
  care: "medicine|gamot|tambal|prescription|checkup|check up|doctor|clinic visit|dental|vaccine|lab test|tablet mg|vitamin|paracetamol|capsules",
  apparel: "t shirt|shirt|short|polo|pants|dress|damit|sapatos|shoe|sandals|slipper|blouse|tees|jacket|uniform",
  beauty: "soap|sabon|shampoo|conditioner|lotion|perfume|fragrance|moisturizer|sunscreen|haircut|gupit|hair spa|makeup|cosmetics|manicure|rebond",
  record: "transaction id|approval code|points|total|reference|amount due|vatable|cashier name|on duty|invoice number|queue|claim stub|paid by|prepared by|received by|change due|payment received|customer copy|printed by|order number|no sale",
};

const aliases = new Map<string, string[]>();
for (const [id, values] of Object.entries(concepts)) {
  for (const alias of values.split("|")) {
    const tags = aliases.get(alias) ?? [];
    if (!tags.includes(id)) tags.push(id);
    aliases.set(alias, tags);
  }
}

const stop = new Set("and the with sa para kay ni for from ng mga on na nga ang per of to a by at this my our kay in fee fees sale paid payment charge bayad cost item items unit pack set new no pcs qty kg gram grams ml price php".split(" "));

function words(text: string) {
  return text.normalize("NFD").toLowerCase().replace(/\p{M}/gu, "").match(/[a-z0-9]+/g)?.slice(0, 48) ?? [];
}

function cues(tokens: string[]) {
  const tags = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    for (let n = 1; n <= 3 && i + n <= tokens.length; n++) {
      const phrase = tokens.slice(i, i + n).join(" ");
      const singular = phrase.length > 4 && phrase.endsWith("s") ? phrase.slice(0, -1) : phrase;
      for (const tag of aliases.get(phrase) ?? aliases.get(singular) ?? []) tags.add(tag);
    }
  }
  return tags;
}

export function categoryFeatures(name: string, profile: Profile, vendor?: string | null) {
  const tokens = words(name);
  const tags = cues(tokens);
  const trade = profile.specialty ?? profile.context;
  const terms = new Map<string, number>();
  terms.set("bias", 0.45);
  terms.set("b:" + profile.context, 0.6);
  if (profile.specialty) terms.set("b:" + trade, 0.55);
  for (const tag of tags) {
    terms.set("c:" + tag, 1.4);
    terms.set("x:" + profile.context + ":" + tag, 0.85);
  }
  for (const word of tokens) {
    if (stop.has(word) || word.length < 3 || !/^[a-z]+$/.test(word)) continue;
    terms.set("w:" + word, 1);
    if (word.length >= 6) terms.set("p:" + word.slice(0, 5), 0.55);
  }
  if (tokens.some((token) => /^\d+(?:kg|g|ml|l|oz|lbs?)$/.test(token))) terms.set("weighed", 0.5);
  if (tokens.some((token) => /^\d+(?:pc|pcs|s|pk|ct|sets?|pairs?)$/.test(token))) terms.set("counted", 0.5);
  if (vendor) {
    const shop = words(vendor);
    for (const tag of cues(shop)) terms.set("v:" + tag, 0.7);
    for (const word of shop) if (word.length >= 4 && /^[a-z]+$/.test(word)) terms.set("s:" + word, 0.55);
  }
  return { terms, tags };
}
