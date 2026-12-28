"use client";

import { useEffect, useRef, useState } from "react";
import CountUp from "@/vendor/react-bits/CountUp";
import StatusMark from "@/vendor/react-bits/StatusMark";

type Field = { label: string; value: string; amount?: number; sure: number };
type Sample = { name: string; fields: Field[]; note: string; odd: boolean };

const SAMPLES: Sample[] = [
  {
    name: "A tidy invoice",
    odd: false,
    note: "Nothing odd found. It still asks you to check against the original.",
    fields: [
      { label: "Vendor", value: "Noordzee Interiors", sure: 98 },
      { label: "Invoice number", value: "2041", sure: 97 },
      { label: "Due date", value: "14 January", sure: 95 },
      { label: "Total (EUR)", value: "", amount: 1845.25, sure: 99 },
    ],
  },
  {
    name: "A suspicious one",
    odd: true,
    note: "The tax is higher than the total. A person should look at this.",
    fields: [
      { label: "Vendor", value: "Quick Parts", sure: 81 },
      { label: "Invoice number", value: "Not found", sure: 0 },
      { label: "Due date", value: "2 March", sure: 64 },
      { label: "Total (EUR)", value: "", amount: 310.4, sure: 58 },
    ],
  },
];

/** A made-up reading that plays when it comes into view, so visitors see what the product gives them. */
export function SampleReading() {
  const [chosen, setChosen] = useState(0);
  const [shown, setShown] = useState(0);
  const [inView, setInView] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const sample = SAMPLES[chosen];
  const finished = shown >= sample.fields.length;

  useEffect(() => {
    if (!root.current) return;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setInView(true), { threshold: 0.35 });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || finished) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setShown((count) => (still ? sample.fields.length : count + 1)), still ? 0 : 520);
    return () => window.clearTimeout(timer);
  }, [inView, finished, shown, sample]);

  return (
    <div ref={root} className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Choose a sample invoice">
        {SAMPLES.map((option, index) => (
          <button
            key={option.name}
            type="button"
            aria-pressed={index === chosen}
            onClick={() => {
              setChosen(index);
              setShown(0);
            }}
            className="btn-secondary aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background"
          >
            {option.name}
          </button>
        ))}
      </div>
      <div className="copies mr-4 rounded-xl border border-line bg-surface p-6 sm:p-8">
        <div className="flex items-center gap-3 border-b border-line pb-4 font-medium">
          <span aria-hidden="true" className="flex">
            <StatusMark
              status={finished ? (sample.odd ? "failed" : "done") : "running"}
              size={24}
              color="var(--muted)"
              doneColor="var(--approve)"
              errorColor="var(--danger)"
            />
          </span>
          {finished ? (sample.odd ? "Needs a look" : "Read") : "Reading the invoice"}
        </div>
        <dl key={chosen}>
          {sample.fields.map((field, index) => (
            <div
              key={field.label}
              className={`grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 border-b border-line py-3 motion-safe:transition-opacity duration-300 sm:grid-cols-[9rem_1fr_8rem] ${index < shown ? "" : "opacity-0"}`}
            >
              <dt className="text-sm text-muted">{field.label}</dt>
              <dd className="text-right font-medium sm:text-left">
                {field.amount === undefined ? (
                  field.value
                ) : (
                  <CountUp to={field.amount} decimals={2} separator="," duration={0.9} startWhen={index < shown} trigger="load" />
                )}
              </dd>
              <dd className="col-span-2 flex items-center gap-2 text-xs text-muted sm:col-span-1">
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-soft" aria-hidden="true">
                  <span
                    className={`block h-full origin-left rounded-full motion-safe:transition-transform duration-700 ${field.sure < 70 ? "bg-carbon" : "bg-approve"}`}
                    style={{ transform: `scaleX(${index < shown ? field.sure / 100 : 0})` }}
                  />
                </span>
                {field.sure}% sure
              </dd>
            </div>
          ))}
        </dl>
        <p className={`pt-4 text-sm motion-safe:transition-opacity duration-300 ${finished ? "" : "opacity-0"}`}>
          <span className={`rounded px-2 py-1 ${sample.odd ? "bg-carbon text-on-accent" : "bg-soft"}`}>{sample.note}</span>
        </p>
      </div>
      <p className="text-sm text-muted">Both invoices are made up.</p>
    </div>
  );
}
