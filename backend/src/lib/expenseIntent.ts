import type { TaxonomyKey } from "./expenseTaxonomy";

const FAMILY = /\b(family|household|pamilya|magkapatid|misis|asawa|bana|mama|papa|nanay|tatay|anak|bunso|inaanak|pinsan|kapatid|parents?|kids?|daughter|son|wife|husband|barkada)\b/;
const HOME = /\b(home(?! based| business| office| delivery| service| depot)|household|bahay|balay|kwarto|pangbahay|sa amin|sa amoa)\b/;
const OWN = /\b(personal(?! care (?:products|items))|sarili(?:ng)?|ko|kong|nako|akong|namin|namo|for myself|for me|my own|day off|bakasyon|vacation)\b/;
const MEAL = /\b(pamahaw|paniudto|panihapon|almusal|agahan|tanghalian|hapunan|merienda|meryenda|breakfast|lunch|dinner|snacks?|supper|meals?|pa canton|pancit|refreshments?)\b/;
const WORK = /\b(staff|team|crew|employees?|workers?|helpers?|empleyado|trabahante|kawani|tindera|clients?|suppliers?|meeting|project leads?|business partners?|overtime)\b/;

function personalIntent(text: string): TaxonomyKey | null {
  const family = FAMILY.test(text);
  const home = HOME.test(text);
  if (!family && !home && !OWN.test(text)) return null;
  if (/\b(office|for work|for business|negosyo|shop use|store use|business use|customers?|home based|home business|home delivery|home service|for staff|for employees)\b/.test(text)) return null;
  if (/\b(karaoke|concert|movie|cinema|sine|videoke|theme park)\b/.test(text)) return "entertainment";
  if (/\b(tuition|school fees?|school uniform|school supplies|enrollment fee)\b/.test(text)) return "education";
  if (/\b(regalo|regalong|gift|cash gift|vaccine ng sarili|my pet)\b/.test(text) && (family || /\b(pusa|aso|pet)\b/.test(text))) return "other_personal";
  if (/\b(check ?up|pedia|pediatrician|dentista|doctor|medicines?|gamot|tambal|reseta|lipid profile|blood test|lab tests?|prescription)\b/.test(text)
    || (/\b\d+ ?mg\b/.test(text) && /\bmaintenance\b/.test(text))) return "healthcare";
  if (/\b(fare|ride home|pamasahe|plete|plite|pasahe|angkas|taxi|bus ticket|airfare)\b/.test(text)
    && (family || /\b(personal|pauwi|pauli|ride home|vacation|bakasyon|fiesta|reunion)\b/.test(text))) return "personal_transport";
  if (/\b(haircut|hair spa|gupit|threading|facial|manicure|pedicure|moisturizer|skincare|toiletries|sunscreen)\b/.test(text)) return "personal_care";
  if (/\b(polo|shirt|pants|dress|sinturon|sapatos|shoes|damit|sinina|pantalon)\b/.test(text)) return "clothing";
  if ((family || home) && /\b(internet|landline|wifi|wi fi|k[ou]ry?ente|electricity|electric|power|water|tubig|utility)\b/.test(text)
    && /\b(bills?|bayad|monthly|konsumo|consumption|kwh)\b/.test(text)) return "personal_bills";
  if (/\b(cereal|pangsaing|groceries|grocery|palengke|bigas|pangsahog)\b/.test(text)) return "groceries";
  if (MEAL.test(text) && !WORK.test(text)) return "food_dining";
  if (home && /\b(bedsheets?|bed sheets?|unlan|unan|blanket|kumot|pillow|dish rack|curtains?|kurtina)\b/.test(text)) return "household";
  return null;
}

// The service being paid for can be different from the equipment or bill it mentions.
const OPERATIONS: readonly [TaxonomyKey, RegExp, RegExp?][] = [
  ["professional_services", /\b(legal review|contract review|legal advice|legal drafting|notarization)\b/],
  ["professional_services", /\b(engineer|architect|designer|surveyor|appraiser|translator|law firm|counsel|consultancy)\b/, /\b(fees?|honorarium|bayad|retainer|services?)\b/],
  ["repairs", /\b(gipa ?ayo|gi ?ayo|pa ?ayo|nag ?ayo|pag ?ayo|gipa ?repair|gipa ?ilis|pina ?kumpuni|kumpuni|kinumpuni|rewinding)\b/],
  ["repairs", /\b(welding|hinang|pinalitan|ilis|servicing|pagpalit|replacement|tambal)\b/, /\b(nabali\w*|sirang|sira|guba\w*|tulo|leak|buslot|lumang|ayaw|broken|damaged|faulty|worn out)\b/],
  ["other_operating", /\b(waste|garbage|basura|trash)\b/, /\b(hauling|collection|disposal|removal)\b/],
  ["bank_fees", /\b(pagpadala|remit|funds?|padala)\b/, /\b(remittance fee|service charge|transfer charge|padala fee)\b/],
  ["advertising", /\b(radio spot|radio ad|boosted reel|sponsored listing|paid listing|paid directory listing|ad placement)\b/],
  ["advertising", /\b(standee|directory listing|billboard|flyers?|tarpaulin|tarp|streamer)\b/, /\b(promo|specials|paid|campaign|sale|marketing)\b/],
  ["training", /\b(class(?:es)?|course|training|certification)\b/, /\b(for staff|for employees|for (?:the )?(?:business|shop|studio) owner|skills development|tuition fee)\b/],
  ["salaries", /\b(suhol|pasahod|overtime pay|ot pay|shift pay|reliever pay)\b/],
  ["salaries", /\b(pay|binayran|bayad|bayaran)\b/, /\b(overtime|reliever|night differential|night shift|sunday shift|holiday shift|extra shift)\b/],
  ["rent", /\b(abang|abangan|bayad (?:sa|ng)) (?:(?:sa|ng|ang) )?(?:p[uw]esto|puwesto|stall|bodega|warehouse|kiosk|opisina|garahe|commercial space)\b/],
  ["water", /\b(water charge|water supply delivery|delivery of water supply|water consumption|water sub ?meter|sub ?meter ng tubig)\b/],
  ["water", /\btubig sa (?:laundryhan|labahan|laundromat|carwash|car wash)\b/],
  ["electricity", /\bsub ?meter\b/, /\b(kwh|power|electric|monthly|month)\b/],
  ["telecom", /\b(landline|telephone|fiber|fibre|broadband)\b/, /\b(bill|subscription|monthly plan|monthly charge)\b/],
  ["insurance", /\b(comprehensive cover|liability cover|fire cover|accident cover)\b/, /\b(annual|policy|premium|vehicle|truck|van|business|shop)\b/],
  ["software", /\b(gallery|tracker|dashboard|platform|scheduler|website|cloud|booking system)\b/, /\b(monthly plan|annual plan|pro account|paid plan)\b/],
  ["transport", /\b(freight (?:for|of|to|from)|habal habal|pakyaw trike|lipat ng|hakot|pag ?hakot|naghatid|nagdala|delivery sa|delivery ng)\b/, /\b(bayad|nagbayad|buyer|supplier|gamit|kahon|boxes|cartons?|cargo|papunta\w*|galing|mula|venue|palengke|bagsakan)\b/],
];

export function expenseIntent(text: string): TaxonomyKey | null {
  if (/\b(not|never|hindi|dili|di para|walang|walay|for resale|for retail sale|to resell|for reselling|pang ?(?:benta|baligya|retail|resell|tinda|restock|resale)|ibenta|ibaligya|stock for sale|retail stock)\b/.test(text)) return null;
  if (/\b(?:licen[sc]e|permit) (?:renewal|application)\b/.test(text)) return null;
  if (/\b(?:rider|courier|delivery)\b/.test(text) && /\b(?:paghatod|paghatid|pagpadala|delivery fee)\b/.test(text)) return "transport";
  if (MEAL.test(text) && WORK.test(text) && !FAMILY.test(text)) return "business_meals";
  const personal = personalIntent(text);
  if (personal) return personal;
  if (/\b(personal use|sariling gamit|for home(?! office| business| delivery)|pang ?bahay|para sa pamilya)\b/.test(text)) return null;
  for (const [key, subject, context] of OPERATIONS) {
    if (subject.test(text) && (!context || context.test(text))) return key;
  }
  return null;
}
