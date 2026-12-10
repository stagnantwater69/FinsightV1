import { Link } from "react-router-dom";
import { PublicLayout, PublicPageHead } from "../components/PublicLayout";
import { SUPPORT_EMAIL, SUPPORT_EMAIL_AVAILABLE } from "../lib/marketingContent";
import { CircleHelp, Mail, MessageSquareWarning } from "lucide-react";

/**
 * Contact.
 *
 * Deliberately NOT a form. Signed-in owners report problems from /support,
 * where the reply comes back; everyone else gets the support address.
 *
 * The address lives in lib/marketingContent — one place to change it, and the
 * Android app's Contact screen shows the same one.
 */

export function Contact() {
  return (
    <PublicLayout>
      <PublicPageHead
        eyebrow="Help Center"
        title="Contact Us"
        lede="Questions, problems, or something FinSight read wrong. We would rather hear about it."
      />

      <div className="mx-auto max-w-[1240px] px-4 py-14 lg:px-6 lg:py-20">
        <div className="grid overflow-hidden rounded-2xl border border-landing-mint-light bg-landing-surface sm:grid-cols-2">
          <section className="p-6 sm:border-r sm:border-landing-mint-light lg:p-9">
            <span
              aria-hidden
              className="flex h-11 w-11 items-center justify-center text-landing-charcoal/60"
            >
              <Mail className="h-5 w-5" />
            </span>
            <h2 className="mt-4 font-landing-display text-lg font-semibold text-landing-charcoal">Report a problem</h2>
            <p className="mt-2 text-sm leading-relaxed text-landing-muted">
              Have an account? Sign in and send it from the app, and the reply comes back there too.
            </p>
            <p className="mt-2.5">
              <Link to="/support" className="inline-flex min-h-tap items-center text-sm font-semibold text-landing-green underline-offset-4 hover:underline">
                Report a problem
              </Link>
            </p>
            <h2 className="mt-6 font-landing-display text-lg font-semibold text-landing-charcoal">Email us</h2>
            {SUPPORT_EMAIL_AVAILABLE ? (
              <>
                <p className="mt-2 text-sm leading-relaxed text-landing-muted">
                  For help, feedback, a copy of your data, or deleting your account. If something went
                  wrong, tell us whether you were on the website or the Android app.
                </p>
                <p className="mt-2.5">
                  <a href={`mailto:${SUPPORT_EMAIL}`} className="inline-flex min-h-tap items-center text-sm font-semibold text-landing-green underline-offset-4 hover:underline">
                    {SUPPORT_EMAIL}
                  </a>
                </p>
              </>
            ) : (
              <p className="mt-2 text-sm leading-relaxed text-landing-muted">
                Email support is not available yet. A support address has not been set up for this
                version of FinSight. You can use the FAQs in the meantime.
              </p>
            )}
          </section>

          <section className="border-t border-landing-mint-light p-6 sm:border-t-0 lg:p-9">
            <span
              aria-hidden
              className="flex h-11 w-11 items-center justify-center text-landing-charcoal/60"
            >
              <CircleHelp className="h-5 w-5" />
            </span>
            <h2 className="mt-4 font-landing-display text-lg font-semibold text-landing-charcoal">Check the FAQs first</h2>
            <p className="mt-2 text-sm leading-relaxed text-landing-muted">
              Most questions are already answered there: whether it works offline, what it costs,
              and what happens to your receipt photos.
            </p>
            <p className="mt-2.5">
              <Link to="/faqs" className="inline-flex min-h-tap items-center text-sm font-semibold text-landing-green underline-offset-4 hover:underline">
                Read the FAQs
              </Link>
            </p>
          </section>
        </div>

        <div className="mt-10 flex gap-4 border-y border-landing-mint-light py-7">
          <MessageSquareWarning aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-landing-green" />
          <div>
            <h2 className="font-landing-display text-base font-semibold text-landing-charcoal">Reporting something FinSight got wrong</h2>
            <p className="mt-2 max-w-3xl text-sm leading-relaxed text-landing-muted">
              Tell us what you were trying to do, what you expected, and what happened. For a receipt,
              include the shop, what was printed, and what FinSight read instead. Please leave out
              passwords.
            </p>
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}
