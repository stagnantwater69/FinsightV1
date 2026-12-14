import type { TaxonomyKey } from "./expenseTaxonomy";
import type { businessUseOf, CategoryConfidence } from "./itemCategoriser";

type Profile = ReturnType<typeof businessUseOf>;
const match = (key: TaxonomyKey, confidence: CategoryConfidence = "medium") => ({ key, confidence });

export const textileInput = /\b(fabrics?|tela|katsa|twill|gabardine|polyester|linen cloth|denim|dri fit|spandex|chiffon|satin|canvas cloth|silk cloth|woven cloth|lona)\b/;
const making = /\b(pang ?gawa|gagawing?|gawing|para gumawa|to make|for making|for production|for assembly|pang ?sagol|ihahalo|pang ?kulay|pang ?halo|itatahi|ikakabit|para ikabit|pang ?tahi|para tahi|to manufacture)\b/;
const stocking = /\b(reseller|retail (?:display|shelf|pack)|next drop|for (?:the )?shelves|replenish (?:the )?shelf|for walk in buyers|to sell|benta ko|pang mine|pa ?order ng|orders ng mga suki|nagpa reserve|pang order|for listings|add to \w+ listings)\b/;
const internalUse = /\b(?:for (?:the |our )?(?:shop|store|stall|business|office|warehouse|cashier|staff|employees|work|workshop)|(?:daily|internal|shop|office|stall|store) use|pang ?gamit|gamitin namin|ginagamit|para gamitin|pang ?linis|for cleaning|for cutting|gamit sa|sa tindahan|sa opisina)\b/;
const equipmentParts = /\b(parts?|spares?|filters?|refills?|blades?|replacement|repair|service|accessories|belt only|motor only)\b/;
const brandedComputer = /\b(thinkpad|ideapad|macbook|vivobook|aspire [357]|chromebook|elitebook|latitude \d+|ipad|galaxy tab|matepad|surface pro)\b/;
const foodInputs = /\b(sago|boba|assam|ceylon|earl grey|mozza|mozzarella|parmesan|cream cheese|dough mix|mascarpone|panko|tempura mix|nata de coco|kaong|macapuno|buko meat|taho|tokwa|malagkit|giniling|kangkong|galunggong|bangus|kasim|liempo|butong|manggang?|calamansi|kalamansi|condensada|condensada creamer|evaporada|oat base|barista blend|tube ice|crushed ice|raw cacao|unroasted|green coffee|arabica|robusta|coffee beans|bread flour|edible wafer|cake flour|icing sugar|ref sugar|gulaman|cornstarch|corn starch|tapioca|tortillas?|chocolate chips|whipping cream|pumpkin puree)\b/;
const foodUse = /\b(for (?:the )?(?:lattes?|brewing|baking|drinks?|frying|toppings?|marinade|batter|fillings?|icing|dough|cake|pizza)|pang ?(?:timpla|luto|piga|halo|gisa|drinks|sahog|prito)|toppings?|pang soak|para ibulad|ihalo|pansahog)\b/;
const farmInputs = /\b(semilya|fingerlings?|fry feed|hatchlings?|chicks?|ducklings?|hatchery stock|spawn|substrate|seedlings?|germination mix|potting mix|rice hulls?|palay seeds?|punla|binhi\w*|pataba|abono|fertili[sz]er|urea|ammonium sulfate|grower|mash|finisher|feeds?|feed pellets?|pakain|pakan|day old chicks?|pesticide|insecticide|fungicide|herbicide|veterinary vaccine|dewormer)\b/;
const craftInputs = /\b(?:clay|porcelain slip|stoneware|glaze|cobalt oxide|pigment|resin|epoxy hardener|fragrance oil|essential oil|shea butter|coconut oil|langis ng niyog|caustic soda|lye|glycerin|paraffin|soy wax|beeswax|candle wicks?|silicone rubber|solihiya|sinamay|abaca|abaka|rattan|kawayan|wood dowels?|sika pole|wood strips?|leather|waxed thread|swivel hooks?|size tags?|garter|dye|tina|stone dust|crushed stone|river sand|washed sand|steel rods?|aluminum sheets?)\b/;

function container(text: string) {
  if (/\b(?:bag|pack|box|sack|bottle|carton|tray|cup)s? of\b/.test(text)) return false;
  return /\b(?:take ?out|disposable|food grade|paper|pet|pp|plastic|clear|kraft|foil|rice meal|molded pulp|glass|gift|empty|mailer|zip|zipper|vacuum|dust|coffee|bread|pastry|cake|egg|milk tea|juice|coex|waybill|stand up|resealable|biodegradable) (?:clear |plastic |flat |paper )?(?:cups?|lids?|clamshells?|pouches?|bags?|sacks?|trays?|boxes|box|bottles?|tubs?|containers?|wrappers?|mailers?)\b/.test(text)
    || /\b(?:pet clr cups?|pp clr cups?|take ?out cntnr|shrink (?:bottle )?caps?|tamper evident seals?|flat lids?|dome lids?|coffee bags? with valve|bottle caps?|bottle sleeves?|belly bands?|pang ?balot|pang ?putos|pang ?pack)\b/.test(text);
}

export function productUse(text: string, profile: Profile, supplier: string) {
  if (/\b(?:not|hindi|dili|never|no) (?:for|pang|to|para|resale|retail|stock)\b/.test(text)) return null;
  const { context, specialty } = profile;
  const retail = context === "reseller";
  const producer = specialty === "production" || specialty === "tailoring";
  const internal = internalUse.test(text);
  const stock = retail && !internal;
  if (/\b(?:chain breaker|screwdriver|pliers|lagari|wrench)\b/.test(text) && /\b(?:mekaniko|technician|phone tech|gamitin|repair bench)\b/.test(text)) return match("tools");
  if (/\b(?:thinkpad|ideapad|vivobook|aspire|macbook)\b/.test(text) && /\b(?:sleeve|cover|screen protector|charger|cable|bag|case|adapter)\b/.test(text)) return null;
  if (stocking.test(text) && !/\b(?:load|sim|data|prepaid)\b/.test(text) && !internal && !making.test(text) && /\w/.test(text.replace(stocking, ""))) return match("inventory");

  if (/\b(?:fabric|cloth|rags?|trapo|basahan|towels?)\b/.test(text) && /\b(?:for cleaning|for wiping|pang ?punas|pang ?linis|pang ?limpyo)\b/.test(text)) return match("store_supplies");
  if (/\b(?:disposable|nitrile|latex|vinyl|food prep) gloves?\b/.test(text) && !stock && context !== "unknown") return match("store_supplies");
  if (/\b(?:rotary (?:fabric )?cutter|fabric scissors|staple gun|seam ripper|measuring caliper|wire stripper|pipe wrench|tin snips|claw hammer|soldering iron)\b/.test(text)) {
    return match(stock && specialty === "hardware" ? "inventory" : "tools");
  }
  if (/\b(?:ink refill|toner cartridge|plotter paper|eco ?solvent|printer ink|ink bottle|thermal receipt paper|pos receipt paper|sublimation ink)\b/.test(text)
    && (!stock || /\b(?:cashier|sa shop|own printer)\b/.test(text))) return match("printing_supplies");
  if (/\b(?:columnar notebook|talaan ng utang|stapler refills?|ledger notebook|cash receipt book)\b/.test(text)
    && (!stock || /\b(?:accounting|cashier|sa tindahan)\b/.test(text))) return match("office_supplies");
  if (/\b(?:checkout counter|display shelves|metal shelving|steel shelving|bangko mahaba|waiting bench)\b/.test(text)) return match("furniture");
  if (/\b(?:paper filters?|filter papers?|coffee filters?)\b/.test(text) && context === "food") return match("store_supplies");
  if (specialty === "salon" && /\b(?:peroxide|developer|hair dye|bleaching powder|gel polish|nail tips?|cuticle remover|hair color)\b/.test(text)) return match("store_supplies");
  if (/\b(?:dishwash(?:ing)? (?:liq|liquid|soap|paste|detergent)|dish soap|laundry detergent)\b/.test(text)
    && (context === "food" || internal)) return match("cleaning_supplies");
  if (/\b(?:cleaner|disinfectant|mop|detergent|bleach)\b/.test(text) && /\b(?:for (?:the )?.*?(?:stall|sink|floor|shop|restroom)|pang ?limpyo)\b/.test(text)) return match("cleaning_supplies");
  if (/\b(?:crushed ice|block ice)\b/.test(text) && /\b(?:display|pang ?lamig|pang ?preserve|pang ?palamig)\b/.test(text)) return match("store_supplies");
  if (!equipmentParts.test(text)) {
    if (/\b(?:coffee grinder|burr grinder|heat press|aerator|paddle wheel|fogger|grow lights?|studio strobes?|insulated fish box|vaccine fridge|chest freezer|industrial chiller|bag sealer|cup sealer|bottle capping machine|vacuum sealer|power washer|dough sheeter)\b/.test(text)
      && !(stock && specialty === "appliances")) return match("equipment");
    if (/\b(?:(?:multifunction|digital|duplex|colour|color|desktop|laser|inkjet) (?:copier|printer)|document scanner)\b/.test(text) && !stock) return match("office_equipment");
    if (brandedComputer.test(text) || /\btablets?\b/.test(text) && /\b(?:inch|wifi|android|orders|cashier|pos)\b/.test(text)) {
      return match(stock && (specialty === "electronics" || specialty === "online") ? "inventory" : "electronics");
    }
  }

  if (context === "food" && /\b(?:anchor|magnolia|emborg|arla|nestle|alaska|cowhead|harvey fresh)\b/.test(text)
    && /\b(?:uht|full ?cr(?:eam|m)|whip(?:ping)? cr(?:eam|m)|evap|condensed|unsalted|butter|wch|all purpose cream|apc|fcm)\b/.test(text)) return match("raw_materials");
  if (/\b(?:epson|canon|brother|hp|ecotank)\b/.test(text) && /\b(?:ink|toner|cartridge|pigment|dye|cmyk)\b/.test(text)
    && !/\b(?:printer|copier|machine)\b/.test(text) && !stock) return match("printing_supplies");
  if (/\b(?:zonrox|domex|mr muscle|lysol|clorox|datu puti dishwashing)\b/.test(text)
    && /\b(?:disinfect\w*|bleach|clnr|cleaner|toilet|tbowl|sanitizer)\b/.test(text) && !stock && context !== "unknown") return match("cleaning_supplies");
  if (container(text) && !/\b(?:bagging machine|sealer machine|dispenser|crusher|mould|mold|cleaning|detergent)\b/.test(text)) {
    if (!stock || /\b(?:packing|packaging|shipping|waybill|mailer|pang ?balot|pang ?putos)\b/.test(text)) return match("packaging_materials");
  }
  if (textileInput.test(text) && !/\b(?:softener|conditioner|cleaner|spray|cutter|scissors|gunting|mesa|table|rack|shelf|shelves|machine|loom|printer|glue|tape|rack|bag|bags|chair|sofa)\b/.test(text)) {
    if (producer || making.test(text)) return match("raw_materials");
    if (stock && specialty === "clothing") return match("inventory");
    if (context === "unknown") return match("raw_materials", "low");
  }
  if (specialty === "printing" && /\b(?:blank|plain|gagawing|heat transfer|sublimation)\b/.test(text) && /\b(?:shirts?|jerseys|mugs?|totes?)\b/.test(text)) return match("raw_materials");
  if (specialty === "repair" && /\b(?:copper tub\w*|ppr|pvc|fittings?|elbows?|couplings?|refrigerant|insulation foam)\b/.test(text)
    && /\b(?:ikabit|kabit|install\w*|customer|project|unit|client)\b/.test(text)) return match("raw_materials");
  if (producer && (craftInputs.test(text) || making.test(text) && /\b(?:cord|thread|sheets?|wire|rope|tubes?|dye|handles?|hooks?|yarn|buttons?|beads?)\b/.test(text))
    && !/\b(?:machine|equipment|maintenance|kit|spatula|brush|scissors|cutter|hammer|knife|table|shelves|chair|rack|mixer|sealer)\b/.test(text)) return match("raw_materials");
  if (/\b(?:potting mix|soil mix|substrate)\b/.test(text) && /\b(?:panghalo|ihalo|to mix|to make)\b/.test(text)) return match("raw_materials");
  if (farmInputs.test(text) && !/\b(?:karton|cartons?|boxes|pang ?ship|mixer|grinder|feeder|dispenser|sprayer|container|storage|machine|trays?|sacks?)\b/.test(text)) {
    if (context === "agriculture") return match("raw_materials");
    if (stock && (specialty === "agri_supply" || /\b(?:feeds?|hatchery|seedlings?|agri\w*|nursery)\b/.test(supplier))) return match("inventory");
  }
  if (context === "food" && !/\b(?:dishwash|dishwashing|dish soap|dishwashing liquid|liquid soap|laundry|detergent|cleaning|shampoo|bleach|disinfectant|machine|maker|mold|mould|cutter|grinder|cleaner|tray|cart|dispenser|measure|scoop|pan|press|oven|mixer|staff|meals?|lunch|dinner)\b/.test(text)
    && (foodInputs.test(text) || foodUse.test(text) && /\b(?:ice cream|milk|cream|fruit|syrup|sugar|juice|oil|egg|flour|powder|chocolate|butter)\b/.test(text))) return match("raw_materials");
  if (stock && /\b(?:dog harness|cat litter|tofu litter|bike chain|inner tube|tws buds|earbuds|bluetooth earphones|screen protectors?|phone cases?|ladies knit|assorted coords|frozen siomai)\b/.test(text)
    && /\b(?:asstd|assorted|wholesale|bulk|pairs|kg|pcs|sizes|mtb|dozen)\b/.test(text)) return match("inventory");
  return null;
}
