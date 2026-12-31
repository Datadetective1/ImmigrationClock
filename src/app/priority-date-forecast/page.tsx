// =============================================================================
// /priority-date-forecast : when might my priority date be reached?
//
// One form, one answer, and three short lines on how the estimate is made.
// The free answer is in years; Pro adds the month range, the pace and a chart.
// =============================================================================

import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { Faq } from "@/components/Faq";
import { offerById } from "@/lib/billing/offers";
import { PriorityDateForecast } from "@/components/PriorityDateForecast";
import { buildMetadata } from "@/lib/seo";
import { ogImagePath } from "@/lib/share";
import { FORECAST_PATH, VISA_BULLETIN_PATH, latestBulletin } from "@/lib/visa-bulletin";
import { historyRange } from "@/lib/visa-bulletin/history";
import { formatMonth } from "@/lib/visa-bulletin/forecast-format";

export const metadata = buildMetadata({
  title: "Green Card Priority Date Forecast & Visa Bulletin Changes",
  description:
    "Compare Final Action Dates and Dates for Filing by category and country. Estimate your green card wait and sign up for free monthly Visa Bulletin alerts.",
  path: FORECAST_PATH,
  image: ogImagePath("page", "visa-bulletin"),
  keywords: [
    "priority date forecast",
    "priority date predictor",
    "when will my priority date be current",
    "visa bulletin predictions",
    "EB-2 India priority date forecast",
    "EB-3 priority date forecast",
    "F2A priority date",
  ],
});

const STEPS = [
  { n: "1", title: "Real bulletins", text: "Final action dates from official State Department bulletins." },
  { n: "2", title: "Measured pace", text: "How far the line moved over the past 1, 2 and 3 years." },
  { n: "3", title: "A range", text: "Your gap divided by that pace. Fast pace, slow pace, typical pace." },
];

export default function PriorityDateForecastPage() {
  const latest = latestBulletin();
  const range = historyRange();
  return (
    <div>
      <PageHeader
        eyebrow="Visa Bulletin"
        title="Green card priority date forecast"
        description="Choose a category and country to compare two Visa Bulletins. Add your priority date for a personal estimate."
        crumbs={[
          { href: "/", label: "Home" },
          { href: VISA_BULLETIN_PATH, label: "Visa Bulletin" },
          { href: FORECAST_PATH, label: "Forecast" },
        ]}
      />
      <div className="container-page max-w-3xl space-y-6 py-8">
        <PriorityDateForecast alertTrialDays={offerById("free-trial").trialDays} />

        <section aria-labelledby="how-heading">
          <h2 id="how-heading" className="text-base font-bold text-white">
            How it works
          </h2>
          <ol className="mt-3 grid gap-3 sm:grid-cols-3">
            {STEPS.map((s) => (
              <li key={s.n} className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent/15 text-sm font-bold text-accent">{s.n}</span>
                <p className="mt-2 text-sm font-semibold text-white">{s.title}</p>
                <p className="mt-1 text-xs text-slate-400">{s.text}</p>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-slate-500">
            {range ? `Based on bulletins from ${formatMonth(range.from)} to ${formatMonth(range.to)}. ` : null}
            Not legal advice. A new law, a surge in demand or a retrogression can change everything.{" "}
            {latest ? (
              <Link href={VISA_BULLETIN_PATH} className="text-accent underline">
                See the {latest.label} bulletin
              </Link>
            ) : null}{" "}
            <Link href="/green-card-wait-time" className="text-accent underline">
              Wait times by category and country
            </Link>
          </p>
        </section>
        <Faq heading="Reading your Visa Bulletin results" items={[
          {
            q: "Why are there two different dates?",
            a: "The Final Action Date concerns visa availability. The Date for Filing is a separate cutoff for submitting paperwork. For adjustment of status in the U.S., check which chart USCIS permits that month. Neither date guarantees approval.",
          },
          {
            q: "What does Current mean on a Visa Bulletin chart?",
            a: "Current means that chart has no priority date cutoff for the listed category and country that month. When a cutoff date is listed, your priority date must be earlier than it, not equal to it.",
          },
          {
            q: "Can I share the comparison without sharing my priority date?",
            a: "Yes. Share comparison and Save image include the category, country and published cutoffs, not your date, email or personal estimate.",
          },
        ]} />
      </div>
    </div>
  );
}
