/**
 * Help and legal copy for the app — a MIRROR of web/src/lib/marketingContent.ts.
 *
 * WHY A COPY AND NOT AN IMPORT: web and mobile are separate packages with no
 * workspace linking them, and Metro will not bundle a file from outside the
 * mobile project root. The same constraint already forced receiptConfirm.ts to
 * exist twice, and the same answer applies — copy it, then make the copy
 * unable to drift.
 *
 * WHAT KEEPS THEM IDENTICAL: tests/helpContent.test.ts imports BOTH this file
 * and the web original across the project boundary and asserts they match,
 * exactly as backend/tests/contract does for the two receipt payload builders.
 * Editing one without the other fails that test.
 *
 * WHY IT MATTERS MORE HERE THAN FOR MOST DUPLICATION: the panel found most
 * small business owners have a phone and no computer, so for a great many of
 * them the app IS where they will read what FinSight does with their records.
 * A privacy notice that says two different things depending on which screen
 * you read it on is worse than one that says nothing.
 *
 * Anything genuinely mobile-only belongs in a different file. This one is a
 * mirror, and a mirror with an extra line in it is no longer a mirror.
 */

export interface Faq {
  q: string;
  a: string;
  /** Grouping on the dedicated FAQ page. Ignored on the landing page. */
  topic: FaqTopic;
}

export const FAQ_TOPICS = ["Getting started", "Using FinSight", "Your data", "Cost and limits"] as const;
export type FaqTopic = (typeof FAQ_TOPICS)[number];

/**
 * Answered honestly, including where the answer is "no".
 *
 * The offline one especially: a landing page that pretends there are no limits
 * is one the owner stops believing the first time they hit one.
 */
export const FAQS: Faq[] = [
  {
    topic: "Getting started",
    q: "What is FinSight and who is it for?",
    a: "FinSight helps small business owners in the Philippines keep track of sales and expenses. It is built for sari-sari stores, food stalls, small shops and similar businesses, and it shows what your own numbers say while there is still time to act on them.",
  },
  {
    topic: "Getting started",
    q: "Do I need to know accounting to use it?",
    a: "No. There is no chart of accounts to set up and no bookkeeping terms to learn. You record what you sold and what you spent, in your own words, and FinSight adds it up.",
  },
  {
    topic: "Getting started",
    q: "How do I start?",
    a: "Sign up with an email and password, or with Google. Add your business, enter how much cash you have now, and give a rough monthly expense estimate. Then record your sales and expenses as they happen.",
  },
  {
    topic: "Getting started",
    q: "What if I don't know my monthly expenses yet?",
    a: "Choose \"I'm not sure yet\" during setup. FinSight leaves the estimate blank instead of guessing, and it won't build a sales target or a large-expense limit on it. Once you mark a full month of records complete, that month's confirmed expenses take over.",
  },
  {
    topic: "Getting started",
    q: "Is it suitable for a business that is just starting?",
    a: "Yes. FinSight needs your own records and nothing else, with no history to import and no minimum size. Your dashboard gets more useful as the weeks of records build up.",
  },
  {
    topic: "Getting started",
    q: "I signed up with Google. Can I also use a password?",
    a: "Yes. Open Profile and set a password. After that you can sign in either way.",
  },
  {
    topic: "Using FinSight",
    q: "Is FinSight available on mobile and desktop?",
    a: "Yes. The web version works in any browser, on a phone or a computer, and both use the same records. There is also an Android app, but it is not on Google Play or any other app store yet.",
  },
  {
    topic: "Using FinSight",
    q: "How does scanning a receipt work?",
    a: "Take a photo of the receipt and FinSight reads the date, store, total and item lines. You check everything it read, and nothing is saved until you confirm it.",
  },
  {
    topic: "Using FinSight",
    q: "What if it reads my receipt wrong?",
    a: "You can change any of it before saving. FinSight also checks whether the item prices add up to the printed total. When they don't, it points at the line it was least sure of so you don't have to hunt for it.",
  },
  {
    topic: "Using FinSight",
    q: "How does FinSight pick a category?",
    a: "It suggests one from the item's words and the categories you chose before. You can add your own filing rules too. Nothing is filed until you confirm the category.",
  },
  {
    topic: "Using FinSight",
    q: "Can I bring in records I already keep in a spreadsheet?",
    a: "Yes. Save the spreadsheet as a CSV file, match your columns to FinSight's, and preview every row. Nothing is added until you confirm the preview.",
  },
  {
    topic: "Using FinSight",
    q: "How does the budget target work?",
    a: "Each expense category gets a monthly budget: its average over your last 3 finished months. If that total is more than your usual sales, flexible costs are trimmed so spending stays below them. You can change any amount. The page shows what you have left, which categories are heading over, and a suggested budget for next month.",
  },
  {
    topic: "Using FinSight",
    q: "What does \"Large expense\" mean?",
    a: "The expense is bigger than a set share of your monthly expense estimate. It is a heads-up, not a hold: the expense already counts in your totals. You can find these under the Large expense filter, or mark one as normal for your business.",
  },
  {
    topic: "Using FinSight",
    q: "Why was one of my expenses flagged?",
    a: "FinSight looks for amounts higher than usual, possible duplicates and changes in repeating bills. A flag does not mean something is wrong. Open the record it points to and check it.",
  },
  {
    topic: "Using FinSight",
    q: "Can it remind me about regular bills?",
    a: "Yes. Add your recurring expenses and they appear on a payment calendar. If a scheduled bill hasn't been recorded, FinSight reminds you.",
  },
  {
    topic: "Using FinSight",
    q: "Can it replace my accountant?",
    a: "No, and it is not meant to. FinSight shows you what your own numbers say. It does not produce official financial statements and it does not file anything for you.",
  },
  {
    topic: "Your data",
    q: "Is my data safe?",
    a: "Your records are tied to your business profile, and the server checks every request against it, so other accounts cannot open your records. Receipt photos are kept in private storage. Opening one creates a link that stops working after ten minutes.",
  },
  {
    topic: "Your data",
    q: "Does the AI assistant see my records?",
    a: "It answers using figures from the business you have open and nothing else, and it says so when your records don't contain the answer. To do this, FinSight sends those figures to a third-party AI service. Receipt scanning works the same way: the photo is sent to a third-party AI service to be read.",
  },
  {
    topic: "Your data",
    q: "Can I get a copy of my data or delete my account?",
    a: "Yes. Email us from the Contact page and say which one you want.",
  },
  {
    topic: "Cost and limits",
    q: "Is FinSight free to use?",
    a: "The Free plan is, with monthly limits on receipt scans, AI questions and CSV imports. Plus raises those limits for a fixed fee per 30 days, paid by GoTyme or Maya transfer and checked by FinSight's team. No card is asked for at sign-up.",
  },
  {
    topic: "Cost and limits",
    q: "Can I use the app offline?",
    a: "Not yet. Recording, receipt scanning and Ask FinSight all need an internet connection, because the reading and the analysis happen on the server.",
  },
];

/** How many appear on the landing page before "See all FAQs". */
export const LANDING_FAQ_COUNT = 6;

// ---------------------------------------------------------------- Tutorials

export interface Tutorial {
  n: number;
  title: string;
  body: string;
}

/**
 * The written steps ARE real: they describe what the product does today, so
 * this is useful before a single video exists. Each is marked "video coming
 * soon" rather than given a play button that does nothing — a control that
 * looks live and isn't teaches a visitor something worse about the product
 * than an honest label.
 */
export const TUTORIALS: Tutorial[] = [
  {
    n: 1,
    title: "Setting up your business",
    body: "Create your account, add a business profile, and enter an opening balance plus a monthly expense estimate. FinSight uses confirmed records to update current funds. Once you confirm a complete past month, its recorded expenses replace the starting estimate as your monthly basis.",
  },
  {
    n: 2,
    title: "Recording expenses and sales",
    body: "Add a purchase with its category, and record the day's sales as a single figure. This is the couple of minutes a day everything else is built on.",
  },
  {
    n: 3,
    title: "Scanning a receipt",
    body: "Photograph a receipt and let FinSight read the date, store, total and item lines. Check what it read, fix anything wrong, then confirm — nothing is saved until you do.",
  },
  {
    n: 4,
    title: "Importing a spreadsheet",
    body: "Bring in records you already keep as a CSV. Match your columns to FinSight's, preview every row, and confirm the ones you want.",
  },
  {
    n: 5,
    title: "Reading your dashboard",
    body: "How your budget target is set, how to read the category breakdown, and what a flagged expense is telling you.",
  },
  {
    n: 6,
    title: "Asking FinSight a question",
    body: "Ask about your own figures in plain language, and understand why it sometimes answers that your records don't cover the question.",
  },
];

// ---------------------------------------------------------------- Contact

/**
 * Deliberately NOT a form, on either platform. A form implies a mailbox
 * someone reads, and there is no endpoint behind one today — a contact form
 * that silently discards messages is worse than no contact page at all.
 */
export const SUPPORT_EMAIL = "finsight777@gmail.com";
/** `.example` is a reserved domain that never receives mail; the website's Contact page applies the same rule. */
export const SUPPORT_EMAIL_AVAILABLE = Boolean(SUPPORT_EMAIL) && !SUPPORT_EMAIL.toLowerCase().endsWith(".example");

// ---------------------------------------------------------------- Legal

export interface LegalSection {
  heading: string;
  /** One or more paragraphs. */
  body: string[];
}

/**
 * The disclaimer both legal documents end with.
 *
 * It is shared because it is the sentence most likely to be quietly dropped
 * when someone tidies a page, and it is the one that must not be — it is what
 * keeps these documents honest about what they are.
 */
export const LEGAL_DISCLAIMER_HEADING = "A note on what this document is.";

/**
 * WHAT THIS IS NOT: lawyer-drafted boilerplate. Generating a document that
 * looks like a reviewed privacy policy, complete with confident claims about
 * regulatory compliance, would be inventing a legal position nobody holds. It
 * would also be the single most damaging thing here to be caught out on,
 * because it is the page a reader is most entitled to trust.
 *
 * So every statement below can be checked against the code — profile-scoped
 * queries, a private storage bucket, ten-minute signed URLs, the assistant's
 * inputs, the correction log — and the closing note says plainly what stage
 * this is at.
 */
export const PRIVACY_SECTIONS: LegalSection[] = [
  {
    heading: "What we store",
    body: [
      "The account details you register with, the business profiles you create, and the records you enter — expenses, sales, categories, and any receipt images or spreadsheets you upload. Nothing is collected from you beyond what you enter or upload.",
    ],
  },
  {
    heading: "Who can see it",
    body: [
      "Your records belong to your business profile, and every request to the server is checked against the profile it claims. One owner's records are not reachable from another owner's account. Receipt images are kept in private storage rather than at a public address; viewing one creates a temporary link that stops working after ten minutes.",
    ],
  },
  {
    /*
     * Added with the admin portal and Plus payments. Every item is what the
     * admin endpoints return (backend tests/contract/adminResponses.test.ts
     * holds the allowlist); change both together.
     */
    heading: "What FinSight's administrators can see",
    body: [
      "The people who run FinSight have an administrator view. It shows your name, email address, how you sign in, whether your account is active, when you joined, how many businesses you have, your plan, and how many receipt scans, AI credits and CSV imports you have used this month. It does not show your sales, expenses, receipts, business names or Ask FinSight chats, and there is no administrator page that opens them.",
      "If you pay for Plus, an administrator checks the payment against what you sent: the channel, reference number, amount, date and your screenshot. Every time an administrator opens the screenshot, that is written to a log. The screenshot is kept in private storage and deleted a year after your payment is approved or rejected. The payment details stay, so there is a record of what you paid. Deleting your account removes both.",
    ],
  },
  {
    heading: "Where AI is involved",
    body: [
      "Two features send data to third-party AI providers: reading a receipt photograph, and answering a question you ask the assistant. Reading a receipt sends the image; asking a question sends figures drawn from your own records. The assistant is never given another business's data, and when your records do not contain an answer it says so rather than estimating one.",
    ],
  },
  {
    /*
     * Added when the extraction feedback loop shipped. The practice it
     * describes is new, it is not obvious from using the app, and "nothing is
     * collected beyond what you enter" above would otherwise be doing more
     * work than it can honestly bear.
     */
    heading: "Corrections you make to a scanned receipt",
    body: [
      "When you confirm a scanned receipt, FinSight records what it read alongside what you confirmed — for every field, whether or not you changed it. That is how it measures its own accuracy and learns which figures it should have doubted.",
      "This stays inside your own records and is deleted with the receipt it came from. It is used to improve the app by hand, by a person reading a summary of what is going wrong most often. If that ever changes — if a correction of yours were to be used to improve extraction for other businesses — this page will say so first.",
    ],
  },
  {
    heading: "How long it is kept",
    body: [
      "Records stay until you delete them. Deleting one also removes the receipt photograph or spreadsheet it came from — once nothing else came from that same upload. A photographed receipt split across several categories keeps its image until the last of those records is gone, because until then the file is still the source of something you can see.",
      "One gap remains, and we would rather name it than let you assume otherwise: a receipt you photograph but never confirm is still stored. Nothing was saved to your books, so there is no record to delete, and automatic clearing of those abandoned scans is not built yet.",
    ],
  },
  {
    heading: "Getting your data out",
    body: [
      "Your records are yours. Contact us if you want a copy of them or want your account and its records removed.",
    ],
  },
];

export const PRIVACY_DISCLAIMER =
  "FinSight is in active development, and this is a plain-language description of how the system actually behaves — not a lawyer-reviewed privacy policy. It will be replaced by a reviewed one before FinSight is offered commercially.";

export const TERMS_SECTIONS: LegalSection[] = [
  {
    heading: "What FinSight is",
    body: [
      "A financial monitoring tool. It records what you enter, organises it, and shows you what your own figures say. The Free plan costs nothing. Plus is optional and raises the monthly limits.",
    ],
  },
  {
    heading: "Paying for Plus",
    body: [
      "You pay by GoTyme or Maya transfer and upload the receipt. FinSight's team checks it against the transfer before Plus starts, and you are told if a payment is rejected and why.",
      "Plus lasts 30 days from approval, or is added to the end of your current Plus period. It does not renew by itself. When it ends your account returns to the Free plan and keeps all its records.",
    ],
  },
  {
    heading: "What it is not",
    body: [
      "It is not an accounting system of record, and it does not produce official financial statements or file anything with any authority. It does not give financial advice — it shows you what the numbers say and leaves the decision with you. For anything official, use a qualified accountant.",
    ],
  },
  {
    heading: "Accuracy, and your part in it",
    body: [
      "Figures read from a receipt photograph are a reading, not a fact. FinSight shows you everything it read and saves nothing until you confirm it, and it marks the values it is unsure about. Checking those before confirming is your responsibility, and the accuracy of your records depends on it.",
    ],
  },
  {
    heading: "Your account",
    body: [
      "Keep your password to yourself — anyone who has it can reach your records. Use FinSight for your own business records, and not to store anything unlawful.",
    ],
  },
  {
    heading: "Availability",
    body: [
      "This is software under active development. Features change, and the service can be unavailable at times. Keep your own copy of anything you cannot afford to lose.",
    ],
  },
];

export const TERMS_DISCLAIMER =
  "This is a plain-language statement of how FinSight is meant to be used, written for a system in development. It is not lawyer-reviewed terms of service, and it will be replaced by reviewed terms before FinSight is offered commercially.";
