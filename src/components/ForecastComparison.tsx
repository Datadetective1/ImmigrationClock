"use client";

import { useState } from "react";
import { trackShare } from "@/lib/analytics";
import { shareComparison, type PublicComparison } from "@/lib/visa-bulletin/comparison";
import { downloadComparison } from "@/lib/visa-bulletin/comparison-image";

export function ForecastComparison({ card }: { card: PublicComparison }) {
  const [notice, setNotice] = useState("");
  const [manual, setManual] = useState(false);
  const share = shareComparison(card);
  const summary = share.text + "\n" + share.url;
  const button = "min-h-[44px] rounded-lg border border-white/15 bg-ink-900 px-3 py-2 text-sm font-semibold text-slate-100 hover:border-accent/70 focus-visible:outline-accent";
  async function shareOrCopy() {
    setNotice("");
    setManual(false);
    trackShare("forecast_comparison");
    if (typeof navigator.share === "function") {
      try {
        await navigator.share(share);
        return;
      } catch (error) {
        if ((error as Error)?.name === "AbortError") return;
        setManual(true);
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(summary);
      setNotice("Comparison copied.");
    } catch {
      setManual(true);
    }
  }

  return (
    <section className="mt-5 rounded-xl border border-white/10 bg-ink-950/60 p-4 sm:p-5" aria-labelledby="movement-title">
      <p className="text-xs font-semibold uppercase tracking-wider text-accent">Visa Bulletin comparison</p>
      <h3 id="movement-title" className="mt-1 text-lg font-bold text-white">
        {card.category} · {card.country}
      </h3>
      <div className="mt-2 divide-y divide-white/10">
        {card.lines.map((line) => (
          <div className="py-3" key={line.title}>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <h4 className="text-sm font-semibold text-slate-100">{line.title}</h4>
              <span className="rounded-md bg-accent/10 px-2 py-1 text-xs font-medium text-accent">{line.change}</span>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-3">
              <div>
                <dt className="text-xs text-slate-400">{card.before.label}</dt>
                <dd className="mt-1 text-sm tabular-nums text-slate-300 sm:text-base">{line.before}</dd>
              </div>
              <div className="border-l border-white/10 pl-3">
                <dt className="text-xs text-slate-400">{card.after.label}</dt>
                <dd className="mt-1 text-sm font-semibold tabular-nums text-white sm:text-base">{line.after}</dd>
              </div>
            </dl>
          </div>
        ))}
      </div>
      <p className="text-xs leading-relaxed text-slate-400">
        U.S. Department of State: <a className="link-accent" href={card.before.source} rel="noreferrer" target="_blank">{card.before.label}</a>
        {" · "}<a className="link-accent" href={card.after.source} rel="noreferrer" target="_blank">{card.after.label}</a>.
        {" "}For adjustment of status, check <a className="link-accent" href="https://www.uscis.gov/visabulletininfo" rel="noreferrer" target="_blank">which chart USCIS allows</a>.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={shareOrCopy} className={button}>Share comparison</button>
        <button type="button" className={button} onClick={() => {
          setNotice("");
          try {
            downloadComparison(card);
            trackShare("forecast_image");
          } catch {
            setNotice("Image unavailable. Copy the text below instead.");
            setManual(true);
          }
        }}>Save image</button>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-slate-400">
        Includes the category, country and public cutoffs. Your priority date, estimate and email stay off the card.
      </p>
      <p role="status" className="text-sm text-accent">{notice}</p>
      {manual && (
        <label className="mt-2 block text-sm text-white">
          Select and copy this comparison
          <textarea readOnly className="mt-1 w-full rounded-lg bg-ink-900 p-3 text-base" rows={8}
            value={summary} onFocus={(e) => e.currentTarget.select()} />
        </label>
      )}
    </section>
  );
}
