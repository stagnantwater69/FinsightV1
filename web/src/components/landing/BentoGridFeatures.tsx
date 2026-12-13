import type { ReactNode } from "react";
import { ArrowRight, BarChart3, Bell, Check, FileSpreadsheet, FileText, MessageSquare, MonitorSmartphone, TrendingUp, Upload, type LucideIcon } from "lucide-react";
import { Money } from "../Money";
import { MEASURE, Rise, SectionHead } from "./grid";
import { CashflowPreview, CrossDeviceDashboardPreview, ReceiptPreview } from "./LandingPreviews";

function FeatureCard({ title, body, icon: Icon, wide = false, fullOnTablet = false, children }: {
  title: string;
  body: string;
  icon: LucideIcon;
  wide?: boolean;
  fullOnTablet?: boolean;
  children: ReactNode;
}) {
  return (
    <Rise className={`min-w-0 ${fullOnTablet ? "sm:col-span-6" : "sm:col-span-3"} ${wide ? "lg:col-span-3" : "lg:col-span-2"}`}>
      <article className="flex h-full flex-col overflow-hidden rounded-2xl border border-landing-mint-light/70 bg-landing-surface p-4 sm:p-5">
        <div className="mb-4 flex items-start gap-3">
          <span className="flex h-11 w-6 shrink-0 items-center justify-center text-landing-charcoal/60">
            <Icon className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0 pt-1">
            <h3 className="font-landing-display text-base font-bold leading-snug tracking-[-0.025em] text-landing-charcoal">{title}</h3>
            <p className="mt-1 text-[13px] leading-relaxed text-landing-muted">{body}</p>
          </div>
        </div>
        {children}
      </article>
    </Rise>
  );
}

function FeatureNote({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3 flex min-h-9 items-center justify-center gap-2 rounded-xl border border-landing-mint-light/60 bg-landing-mint-pale/70 px-3 py-2 text-center text-[13px] font-medium text-landing-charcoal">
      {children}
    </p>
  );
}

function BudgetPreview() {
  return (
    <div className="mt-auto rounded-xl border border-landing-mint-light/60 p-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs text-landing-muted">Monthly budget</p>
          <p className="mt-1 text-xl font-bold text-landing-charcoal">₱<Money value={40000} bare decimals={false} /></p>
        </div>
        <div>
          <p className="text-xs text-landing-muted">Spent so far</p>
          <p className="mt-1 text-xl font-bold text-landing-charcoal">₱<Money value={26800} bare decimals={false} /></p>
        </div>
      </div>
      <div aria-hidden className="mt-4 h-3 overflow-hidden rounded bg-landing-mint-pale">
        <div className="h-full w-[67%] rounded bg-landing-green" />
      </div>
      <div className="mt-3 flex flex-wrap justify-between gap-2 text-xs">
        <p className="font-semibold text-landing-charcoal">₱<Money value={13200} bare decimals={false} /> left to spend</p>
        <p className="text-landing-muted">67% used</p>
      </div>
    </div>
  );
}

function AskPreview() {
  return (
    <div className="mt-auto">
      <p className="ml-auto w-fit max-w-[90%] rounded-xl rounded-br-sm border border-landing-mint-light/60 bg-landing-mint-pale px-4 py-3 text-[13px] text-landing-charcoal">
        Which expense category is largest?
      </p>
      <div className="mt-3 flex items-center gap-3">
        <img src="/newmascotlogo.png" alt="" width={44} height={44} loading="lazy" className="h-11 w-11 shrink-0 rounded-full border border-landing-mint-light bg-white object-contain p-1" />
        <p className="max-w-[85%] rounded-xl rounded-bl-sm border border-landing-mint-light/60 bg-landing-cream/60 px-4 py-3 text-[13px] leading-relaxed text-landing-charcoal">
          Supplies account for <strong>₱<Money value={12400} bare decimals={false} /></strong> this month.
        </p>
      </div>
      <p className="mt-3 text-center text-[11px] text-landing-muted">Based on your records</p>
    </div>
  );
}

// The importer's column-matching step: the owner's own headings on the left,
// the FinSight field each one fills on the right.
const IMPORT_COLUMNS = [
  ["Petsa", "Date"],
  ["Item", "Description"],
  ["Total", "Amount"],
];

export function BentoGridFeatures() {
  return (
    <section id="features" aria-labelledby="features-title" className="scroll-mt-20 bg-landing-cream">
      <div className={`${MEASURE} py-14 sm:py-20`}>
        <SectionHead
          eyebrow="Everything your shop needs"
          id="features-title"
          title="Designed for how small business owners actually work"
          lede="From daily records to a clearer view of your business."
        />
        <div className="mt-7 grid grid-cols-1 gap-3 sm:grid-cols-6 lg:gap-4">
          <FeatureCard title="Monthly budget" body="Set a spending limit per category and see what is left this month." icon={BarChart3} wide>
            <BudgetPreview />
          </FeatureCard>
          <FeatureCard title="Ask FinSight" body="Get answers from your business records." icon={MessageSquare} wide>
            <AskPreview />
          </FeatureCard>
          <FeatureCard title="Receipt capture" body="Snap a receipt and extract the details." icon={FileText}>
            <div className="landing-hero-demo h-[190px] overflow-hidden rounded-xl [&>.lp-receipt-scene]:h-full [&>.lp-receipt-scene]:w-full">
              <ReceiptPreview compact />
            </div>
            <FeatureNote><Check className="h-4 w-4 text-landing-green" aria-hidden />Review, then save.</FeatureNote>
          </FeatureCard>
          <FeatureCard title="Unusual expense alerts" body="Spot amounts higher than usual and possible duplicates." icon={Bell}>
            <div className="flex min-h-[190px] flex-1 items-center rounded-xl border border-landing-red/25 bg-landing-red/5 p-4">
              <div className="flex items-start gap-3">
                <TrendingUp className="mt-0.5 h-6 w-6 shrink-0 text-landing-red" aria-hidden />
                <div>
                  <p className="text-sm font-bold text-landing-charcoal">Higher than usual</p>
                  <p className="mt-2 text-[13px] leading-relaxed text-landing-muted">Office supplies<br />₱<Money value={4320} bare decimals={false} /> this month<br />(about 2× the usual amount)</p>
                </div>
              </div>
            </div>
            <FeatureNote>Review the source record</FeatureNote>
          </FeatureCard>
          <FeatureCard title="Sales & expense analytics" body="See your sales and expenses over time." icon={BarChart3} fullOnTablet>
            <div className="landing-hero-demo flex min-h-[190px] flex-1 items-center overflow-hidden rounded-xl bg-white">
              <CashflowPreview />
            </div>
            <FeatureNote>Compare your recorded totals</FeatureNote>
          </FeatureCard>
          <FeatureCard title="Phone + web" body="Use the same records in any browser, on your phone or computer." icon={MonitorSmartphone} wide>
            <CrossDeviceDashboardPreview />
            <FeatureNote>Android app in testing, not yet in app stores</FeatureNote>
          </FeatureCard>
          <FeatureCard title="Bring in your spreadsheet" body="Already keep records in Excel? Import the CSV and start with your history." icon={Upload} wide>
            <div className="flex min-h-[220px] flex-1 flex-col justify-center gap-3">
              <div className="flex items-center gap-3 rounded-xl border border-landing-mint-light/60 px-3 py-3">
                <FileSpreadsheet className="h-8 w-8 shrink-0 text-landing-green" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="break-all text-[13px] font-medium text-landing-charcoal">my-sales-2025.csv</p>
                  <p className="mt-1 text-xs text-landing-muted">Your existing file</p>
                </div>
                <Upload className="h-4 w-4 shrink-0 text-landing-green" aria-hidden />
              </div>
              <div className="rounded-xl border border-landing-mint-light/60 px-3 py-2.5">
                <p className="text-xs text-landing-muted">Your columns, matched for you</p>
                <ul className="mt-2 space-y-1.5">
                  {IMPORT_COLUMNS.map(([theirs, ours]) => (
                    <li key={theirs} className="flex items-center gap-2 text-[13px] text-landing-charcoal">
                      <span className="w-24 truncate rounded-md bg-landing-cream px-2 py-0.5">{theirs}</span>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-landing-muted" aria-hidden />
                      <span className="min-w-0 flex-1 truncate font-medium">{ours}</span>
                      <Check className="h-4 w-4 shrink-0 text-landing-green" aria-hidden />
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <FeatureNote>Check a preview before anything is saved.</FeatureNote>
          </FeatureCard>
        </div>
      </div>
    </section>
  );
}
