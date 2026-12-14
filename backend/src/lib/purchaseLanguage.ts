import type { businessUseOf } from "./itemCategoriser";
import type { TaxonomyKey } from "./expenseTaxonomy";

// Pair an expense with its purpose even when a model, month or payee separates the words.
const events: readonly [TaxonomyKey, RegExp, RegExp?][] = [
  ["repairs", /\b(replace(?:ment)?|change|papalit|pinalitan|palit|ayusin|maintenance|service(?! fee\b)|fix)\b/, /\b(labou?r|technician|mechanic|mekaniko|service fee|parts and service)\b/],
  ["repairs", /\b(sharpening|hasa|pahasa|sharpen)\b/, /\b(service|fee|blades?|clipper|gunting|scissors|knife|knives|chainsaw)\b/],
  ["fuel", /\b(lpg|gasul|gas tank|cooking gas|liquefied petroleum gas)\b/, /\b(refill|refilled|refilling|karga|pakarga|pa ?refill|palit tangke)\b/],
  ["bank_fees", /\b(deposit|withdrawal|transfer|account|bank|remittance|payment gateway|card processing)\b/, /\b(fees?|service charges?|transaction charges?)\b/],
  ["telecom", /\b(internet|broadband|mobile data|wifi|wi fi)\b/, /\b(monthly|plan|service|subscription|bill|fiber|postpaid)\b/],
  ["transport", /\b(cod service fee|freight charges?|delivery charges?|plete|pamasahe|plite|pasahe)\b/],
  ["employee_benefits", /\bemployer\b/, /\b(share|portion|contributions?|premium)\b/],
  ["professional_services", /\b(freelance|freelancer|contractor|consultant|specialist|auditor|consulting|soil testing|lab testing)\b/, /\b(bayad|fees?|services?|retainer|talent fee|honorarium)\b/],
  ["training", /\b(masterclass|webinar|training course|seminar|skills training|workshop registration)\b/],
  ["repairs", /\b(pa ?service|pag ?ayo|pina ?repair|pa ?vulcanize|pina ?vulcanize|pa ?ayos|nag ?ayos)\b/],
  ["repairs", /\b(ayos|hinang|tubero|mekaniko|welder|plumber|electrician|technician)\b/, /\b(tagas|sira|sirang|leak|labor|labour|fee|bayad|broken|replacement)\b/],
  ["software", /\b(photoshop|canva|lightroom|quickbooks|xero|autocad|figma|zoom|adobe|dropbox|google drive|microsoft office|google workspace|chatgpt|saas)\b/, /\b(subscription|plan|monthly|annual|renewal|license)\b/],
  ["business_meals", /\b(meals?|lunch|dinner|breakfast|snacks?|merienda|meryenda|hapunan|tanghalian)\b/, /\b(crew|workers?|staff|employees?|team|empleyado|kawani|trabahante|tindera|helpers?|personnel)\b/],
  ["advertising", /\b(promo|promotional|sale|marketing|campaign|advertising)\b/, /\b(tarp|tarpaulin|poster|flyers?|banners?|streamer|leaflets?)\b/],
  ["software", /\b(software|saas|cloud storage|web hosting|domain renewal|microsoft 365|ms ?365|m365|office 365|google workspace|canva pro|adobe creative cloud|shopify)\b/],
  ["software", /\b(online|cloud|app|website|store plan|pos system|accounting system|platform)\b/, /\b(subscription|renewal|annual sub|monthly plan|license fee)\b/],
  ["employee_benefits", /\b(employer share|employer contributions?|staff benefits?|employee benefits?|hmo|health plan)\b/],
  ["employee_benefits", /\b(sss|philhealth|pag ?ibig|hdmf|medical allowance)\b/, /\b(employer|employees?|staff|contributions?|remittance|premium|share|company)\b/],
  ["interest", /\b(interest|interes|tubo)\b/, /\b(loan|financing|mortgage|utang|pautang|hiniram|amortization|credit line)\b/],
  ["business_taxes", /\b(income tax|percentage tax|withholding tax|property tax|business tax|expanded withholding|vat payable|vat payment|amilyar)\b/],
  ["business_taxes", /\bbir\b/, /\b(payment|tax|vat|remittance|bayad|2551q|2550q|1701q)\b/],
  ["insurance", /\b(insurance|comprehensive coverage|ctpl)\b|\bpolicy\b.*\bpremium\b/],
  ["insurance", /\bpolicy\b/, /\b(vehicle|auto|truck|fire|fleet|liability|comprehensive|motor)\b/],
  ["training", /\b(training|courses?|workshop|seminar|webinar|certification|conference)\b/, /\b(fee|course fee|enroll?ment|registration|tuition|skills|safety|online|staff|employee|attendance)\b/],
  ["professional_services", /\b(professional fee|legal fees?|consultation fee|notarial|audit fee|accounting fee|bookkeeping fee|consultancy fee|tax preparation|retainer fee)\b/],
  ["professional_services", /\b(cpa|attorney|abogado|accountant|auditor|consultant|dentist|vet|veterinarian|lawyer|bookkeeper)\b/, /\b(fees?|pf|tf|consultation|konsulta|konsultasyon|bayad|retainer|services?)\b/],
  ["bank_fees", /\b(bank charges?|maintaining balance|below minimum balance|instapay fee|pesonet fee|transfer fee|processing fee sa bank|atm fee|bounced check|returned check|overdraft fee)\b/],
  ["bank_fees", /\b(tseke|cheque|checking account)\b/, /\b(penalty|charge|tumalbog|fees?)\b/],
  ["advertising", /\b(advertising|paid promotion|ad spend|sponsored (post|reel|ads?|video|content)|boosted post|marketing campaign|promoted listings?|promotional campaign)\b/],
  ["advertising", /\b(ig|fb|facebook|instagram|tiktok|google|social media|lazada|shopee|meta|flash sale)\b/, /\b(ads?|advertising|promotion|boost|boosting|sponsored|promote|campaign)\b/],
  ["repairs", /\b(maintenance service|preventive maintenance|change oil service|tune ?up|reconditioning|pa ?welding|pinaayos|pag ?ayos)\b/],
  ["repairs", /\b(replacement|replace|palit|palitan|welding|descaling|ayos|cleaning)\b/, /\b(svc|service|labor|labour|technician|panday|mekaniko)\b/],
  ["repairs", /\b(ayos|palit|palitan)\b/, /\b(motor|bearing|belt|compressor|gulong|filter|brakes?|pump)\b/],
  ["water", /\b(water|tubig)\b/, /\b(utility|utilities|bayad|konsumo|bill|meter reading|district|cubic meters?|cu m|monthly bill|consumption)\b/],
  ["electricity", /\b(kuryente|kurente|koryente|kuryinti|electricity bill|electric cooperative|electric consumption|power consumption|electric bill|kwh)\b/],
  ["rent", /\b(upa|renta|rent|rental|lease)\b/, /\b(office|stall|pwesto|puwesto|puesto|garahe|garage|space|warehouse|bodega|store|shop|building|opisina|kiosk|commercial|lupa|tindahan|premises|unit)\b/],
  ["licenses", /\b(registration|rehistro|renewal)\b/, /\b(lto|truck|van|vehicle|motorcycle|sasakyan|dti|barangay|bir|business name|business permit|permit)\b/],
  ["telecom", /\b(mobile data|data plan|fiber internet|broadband|wifi bill|wi fi bill|magic data|postpaid plan|internet subscription)\b/],
  ["transport", /\b(courier|freight|shipping|delivery|transport|logistics|rider|paghatid)\b/, /\b(fees?|charges?|fare|pamasahe|bayad|cost|service fee|surcharge)\b/],
  ["business_meals", /\b(lunch|dinner|breakfast|coffee|snack|meal|merienda|tanghalian|hapunan|meryenda)\b/, /\b(clients?|supplier|customers?|meeting|business partners?|delegates?)\b/],
];

export function expenseConcept(text: string): TaxonomyKey | null {
  for (const [key, subject, context] of events) {
    if (!subject.test(text) || (context && !context.test(text))) continue;
    if (key === "repairs" && /\bfor (?:preventive )?maintenance\b/.test(text)) continue;
    return key;
  }
  return null;
}

// A supplier narrows the meaning of a product cue. The supplier alone cannot identify the item.
export function supplierConcept(text: string, vendor: string, context: ReturnType<typeof businessUseOf>["context"]): TaxonomyKey | null {
  if (!vendor || /\b(fees?|charges?|rent|maintenance|repair|delivery|services?|labor|commission|invoice|bills?)\b/.test(text)) return null;
  if (context === "reseller" && /\b(wholesalers?|distributors?|wholesale|cash and carry|trading|merchandising)\b/.test(vendor)
      && /\b([2-9]|\d{2,}) ?x ?\d+ ?(g|kg|ml|l|pcs?|oz)\b|\b(case|carton|box|bundle) of \d+\b/.test(text)) return "inventory";
  if (context === "food") {
    if (/\b(coffee|roasters?|roastery)\b/.test(vendor) && /\b(ground|arabica|robusta|roast|beans?|blend|espresso)\b/.test(text)) return "raw_materials";
    if (/\b(baking|bakery|pastry|food ingredients|bakers?) (?:supplies|depot|warehouse|supply|ingredients)\b/.test(vendor)
      && /\b(premix|mix|base|icing|flavou?r|filling|glaze|shortening|yeast|cocoa|compound|whipping|baking|extract)\b/.test(text)) return "raw_materials";
    if (/\b(meat|fish|seafood|poultry|meats|butcher|produce)\b/.test(vendor)
      && /\b(fillets?|breast|chops?|loin|cuts?|minced|ground|boneless|whole|fresh|frozen)\b/.test(text)) return "raw_materials";
  }
  if (context === "agriculture" && /\b(agri|agricultural|feeds?|farm|hatchery|nursery|veterinary|poultry)\b/.test(vendor)
    && /\b(mash|starter|finisher|grower|pellets?|seed|seedlings?|concentrate|premix|foliar|cuttings?)\b/.test(text)) return "raw_materials";
  if (/\b(packaging|plastics|containers)\b/.test(vendor)
    && /\b(resealable|kraft|zipper|stand up|corrugated|liner|mailer|pouches?|wrap|sleeves?|biodegradable|sealable|clamshell)\b/.test(text)) return "packaging_materials";
  if (/\b(globe|smart|sun cellular|dito|pldt|converge|telecom)\b/.test(vendor)
    && /\b(load|promo|postpaid|prepaid|data pack|go ?\d+|surf ?\d+|internet|broadband)\b/.test(text)
    && (context !== "reseller" || /\b(business|office|tindahan|shop|work|orders?)\b/.test(text))) return "telecom";
  return null;
}

export function supplyConcept(text: string, { specialty, context }: ReturnType<typeof businessUseOf>): TaxonomyKey | null {
  const retailer = context === "reseller";
  const producer = specialty === "production" || specialty === "tailoring";
  if (producer && /\b(planks?|lumber|plywood|hardwood|wood glue|wood stain|wood filler|wood veneer|sinulid|zippers?|fabric|tela)\b.*\b(for|para sa|pang|panggawa|to make)\b/.test(text)) return "raw_materials";
  if (specialty === "clinic" && /\b(disinfectant|sterilizing solution|sanitizer|cleaning spray|bleach)\b/.test(text)) return "cleaning_supplies";
  if (specialty === "lodging" && /\b(guest|hotel|rooms?|toiletries|amenities)\b/.test(text)
    && /\b(soap|shampoo|conditioner|towels?|slippers?|toothbrush|bath gel|tissue|toilet paper)\b/.test(text)) return "store_supplies";
  if (specialty === "fitness" && /\b((?:exercise|yoga|gym|pilates) mats?|dumbbells?|kettlebells?|treadmill|weight bench|exercise bike|resistance bands?)\b/.test(text)) return "equipment";
  if (specialty === "clinic" && /\b(scaler|x ray machine|dental chair|sterilizer|nebulizer|microscope|ultrasound machine|suction unit|exam table)\b/.test(text)
    && !/\b(tips?|refill|replacement|tubing|parts?|cover)\b/.test(text)) return "equipment";
  if (specialty === "clinic" && /\b(cotton (?:rolls?|balls?)|disposable|latex gloves?|alcohol swabs?|saliva ejectors?|dental floss|impression material|patient bibs?)\b/.test(text)) return "store_supplies";
  if (specialty === "repair" && /\b(shoe soles?|rubber soles?|sole sheets?|heel tips?|leather patches?|shoe glue|replacement screens?|spare parts?)\b/.test(text)
    && /\b(orders?|customers?|clients?|jobs?|repair|sapatos)\b/.test(text)) return "raw_materials";
  if (/\b(air pillows?|bubble mailers?|shrink (?:wrap|seals?|bands?)|vacuum bags?|zip ?lock bags?|packing peanuts|tamper seals?|bottle seals?|packing foam|packing paper|parcel bags?)\b/.test(text)
    || (/\b(bags?|pouches?|wrappers?|cartons?|boxes?|envelopes?|wrap|film|sacks?|seals?)\b/.test(text)
    && /\b(for packing|folded laundry|pang ?repack|for shipments?|for packaging|pang ?delivery|pang ?balot|pang ?take ?out|pam ?balot|for customer orders?)\b/.test(text))) return "packaging_materials";
  if (/\b(laptop|notebook computer|desktop computer|monitor|tablet|external ssd|wireless router|smartphone)\b/.test(text)
    && /\b(for|pang|para sa|gamit sa)\b.*\b(office|work|business|accounting|bookkeeping|admin|cashier|pos|inventory|staff|studio|editing|design|livestream|classes|negosyo|opisina|tindahan)\b/.test(text)) return "electronics";
  if (/\b(pam ?balot|pang ?balot|pang ?pack|for repacking|packing material|pang ?ship|for parcels?|parcel packaging|packing orders)\b/.test(text)
    && /\b(bags?|pouches?|wrappers?|paper|papel|karton|kahon|box|boxes|film|rolls?|plastic|tapes?|foil|supot|sacks?|stickers?|sleeves?)\b/.test(text)) return "packaging_materials";
  if (/\b(produce bags?|net bags?|bouquet sleeves?|sealing film|shipping labels?|cookie wrappers?|resealable (?:plastic |shirt |food )?bags?|cardboard tubes?|karton tubes?|garment bags?)\b/.test(text)) return "packaging_materials";
  if (/\b(degreaser|disinfectant|dish soap|floor cleaner|panlinis|pang ?kusot|scrubbing brush)\b/.test(text)
    && (!retailer || /\b(area|floor|shop|office|kitchen|para sa|for cleaning|counter|staff)\b/.test(text))) return "cleaning_supplies";
  if (/\b(diesel|unleaded|gasoline|gasolina)\b/.test(text) && /\b(delivery|trip|pang ?hakot|liters?|litres?|refuel|fuel|karga|truck|van|multicab|byahe)\b/.test(text)
    && !/\b(engine|motor oil|pump|filter|injector)\b/.test(text)) return "fuel";
  if (/\b(data load|mobile load|prepaid load|load)\b/.test(text) && /\b(pang|para sa|for) (?:live|online|business|work|customers?|orders?|buyers?)\b/.test(text)) return "telecom";
  if (/\b(webcam|usb camera|drawing tablet|graphic tablet|camera|ring light|tablet|smartphone|microphone)\b/.test(text)
    && /\b(streaming|live selling|online class|lessons?|classes|cashier|pos|video calls?|for work|for orders|drawing|graphic)\b/.test(text)) return "electronics";
  if (/\b(estante|book ?shelves|storage shelves?|shelving unit|(?:bar|high|tall|counter) stools?|work ?table|mesa|waiting bench|waiting chairs?)\b/.test(text)
    && !/\b(tablet|table saw|table top|table cloth)\b/.test(text)) return "furniture";
  if (/\b(bangko|bench|stools?|chairs?)\b/.test(text) && /\b(waiting|reception|seating|lobby|customers?)\b/.test(text)) return "furniture";
  if (/\b(reusable (?:serving )?(?:trays?|crates?)|display crates?|takalan|measuring scoop)\b/.test(text)) return "store_supplies";
  if (specialty === "grooming" || specialty === "salon") {
    if (/\b(shampoo|conditioner|pet wipes?|ear wipes?|cotton pads?|grooming spray|nail polish|hair color|hair dye|wax strips?)\b/.test(text)) return "store_supplies";
    if (/\b(suklay|combs?|clippers?|grooming shears?|nail cutters?)\b/.test(text)) return "tools";
    if (/\b(blower|grooming table|drying cage|sterilizer|hair dryer)\b/.test(text)) return "equipment";
  }
  if (context === "agriculture" && /\b(binhi|binhing|punla|seedlings?|cuttings?|potting mix|seed stock|fertili[sz]er|pataba|abono|animal feed|chick starter|fingerlings?)\b/.test(text)) return "raw_materials";
  if ((context === "food" || producer) && /\b(for (?:the )?(?:next )?batch|para sa (?:next )?batch|pang ?sahog|pang ?halo|pang ?gisa|pang ?kinilaw|for marinating|for cooking|for production|for baking)\b/.test(text)
    && /\b(fillets?|fish|meat|chicken|pork|beef|flour|sugar|salt|milk|yeast|syrup|labuyo|chili|sili|garlic|bawang|seasoning|oil|spices?|sauce|harina|itlog|asukal|gatas|isda|manok|baboy|karne|asin)\b/.test(text)) return "raw_materials";
  if (context === "food" && /\b(yogurt base|soft serve mix|ice cream mix|premix|flavoring|flavouring|chocolate chips|coffee grounds|milk tea powder|bread improver|cake flour|food coloring|baking powder|baking soda|gelatin powder|powdered mix)\b/.test(text)) return "raw_materials";
  if (context === "food" && /\b(pang ?(?:frosting|timpla|luto|bake|baking|masa|sahog|cookies|chiffon)|para lutuon|for (?:icing|frosting|ganache|dough|batter)|tanglad|lemongrass|monggos?|munggo|santan|coconut milk|couverture)\b/.test(text)) return "raw_materials";
  if (specialty === "clinic" && /\b(syringes?|gauze|exam gloves?|nitrile gloves?|dental bibs?|sutures?|dental composite|disposable needles?|tongue depressors?|surgical masks?)\b/.test(text)) return "store_supplies";
  if (specialty === "studio" && /\b(tripod|light stand|softbox|backdrop|gimbal|reflector|camera rig|strobe|flash kit|studio lights?)\b/.test(text)) return "equipment";
  if (/\b(replacement|spare)\b/.test(text) && /\b(brushes|bits?|blades?|wrenches)\b/.test(text)) return "tools";
  if (/\b(mailers?|shipping pouches?|courier pouches?|take ?out boxes?|sando bags?|supot|bubble wrap|packing tape|waybill pouches?)\b/.test(text)
    || (/\b(pouch|karton|boxes?|cartons?|bags?)\b/.test(text) && /\b(shipping|packaging|window|deliver|courier|parcel|pang ?balot|take ?out|dispatch)\b/.test(text))) return "packaging_materials";
  if (/\b(price tags?|price labels?|shopping baskets?|shelf labels?)\b/.test(text)
    || (/\b(tags?|basket|labels?)\b/.test(text) && /\b(presyo|display|mamimili|shoppers?)\b/.test(text))) return "store_supplies";
  if (/\b(hand ?wash|soap|sanitizer|sabon|disinfectant|hand towels?)\b/.test(text)
    && /\b(sink|staff|restroom|washroom|customers?|shop use)\b/.test(text)) return "cleaning_supplies";
  if (/\b(gasolina|diesel fuel|unleaded|petrol|gasoline|krudo|\d{2,3} ?ron)\b/.test(text)
    && !/\b(engine|pump|generator|filter|motor oil)\b/.test(text)) return "fuel";
  const internal = /\b(gamit (sa|ng)|for work|office use|for (the |our )?(shop|office|warehouse|workshop)|pang backup|for (?:the )?(?:delivery|company|fleet) (?:truck|van|car|vehicle))\b/.test(text);
  if (retailer && !internal) return null;
  if (/\b(bar clamps?|c clamps?|chisels?|hammers?|pliers|screwdrivers?|hand tools?|wrenches|wrench|gunting|shears|boning knife|chef s knife|pruners?|cleaver|triangular scale|drafting scale)\b/.test(text)) return "tools";
  if (/\b(oven|burner|gas range|stove|griddle|fryer|griller)\b/.test(text) && /\b(gas|lpg|electric|commercial|industrial|brand new|deck)\b/.test(text)
    && !/\b(refill|cylinder|tank|hose|regulator|gasul|fuel|parts?|repair|replacement)\b/.test(text)) return "equipment";
  if (/\b(chafer|chafing dish|transplanter|automatic feeder|table saw|drill press|autoclave|sewing machine|industrial mixer|industrial oven|pressure washer|incubator|rotisserie|misting system|(?:front|top) load(?:ing)? washer|air compressor|compressor for tire service|makina (?:sa |pang ?)?(?:pag)?tahi)\b/.test(text)) return "equipment";
  if (/\b(paper shredder|document scanner|time recorder|photocopier|laminating machine|plotter)\b/.test(text)) return "office_equipment";
  if (/\b(gps navigator|earbuds|headset|external (ssd|drive|hdd)|camera body|mirrorless camera|memory card|usb drive|hard drive)\b/.test(text)) return "electronics";
  if (producer && /\b(fabric|denim|tela|katsa|yarn|lumber|mahogany|plywood|timber|wood planks?|leather hides?|cement|rebar|gravel|hollow blocks?|concrete mix|sheet metal|steel sheets?|resin|cotton thread|(?:hardwood|wood|lumber|kiln dried|timber) (?:boards?|planks?|sheets?|strips?)|wood glue|wood stain|wood filler|wood veneer|kawayan|rattan|bamboo poles?|wood varnish|sinulid|thread|zippers?|buttons?|garter|elastic bands?)\b/.test(text)) return "raw_materials";
  if (/\b(bookcase|filing cabinet|office chair|work desk)\b/.test(text)) return "furniture";
  return null;
}
