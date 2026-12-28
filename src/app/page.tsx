import { ArrowRight, Copy, FileSearch, Link2Off, Repeat, Users } from "lucide-react";
import Link from "next/link";
import { StatusIndicator } from "@/vendor/watermelon/StatusIndicator";
import { BrandMark } from "./brand-mark";
import { GlowCard } from "./glow-card";
import { FoldInvoice } from "./landing/fold-invoice";
import { SampleReading } from "./landing/sample-reading";
import { SignPad } from "./landing/sign-pad";

// Every claim here is something the product does today; what is not built yet is under "Coming next" (spec 010).
const PROMISES = [
  {
    icon: Users,
    title: "Your invoices stay yours",
    text: "Each organization sees only its own files. The database itself enforces that, not just the pages.",
    wide: true,
  },
  { icon: Copy, title: "No paying twice", text: "Upload the same file again and it points you to the first one." },
  { icon: FileSearch, title: "Files are checked", text: "A file has to really be a PDF, PNG or JPEG, whatever its name says." },
  { icon: Repeat, title: "A second opinion", text: "Not convinced? Have an invoice read again. Each one can be read up to three times." },
  { icon: Link2Off, title: "Links that expire", text: "Download links stop working after a minute, so an old forwarded one no longer works." },
];

export default function Home() {
  return (
    <>
      {/* Above the folding invoice, whose canvas is larger than its box and takes the pointer. */}
      <header className="night relative z-20">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-5">
          <span className="flex items-center gap-2 font-semibold">
            <BrandMark className="size-7" />
            Approval Desk
          </span>
          <Link href="/sign-in" className="btn-secondary">
            Sign in
          </Link>
        </div>
      </header>

      <main className="flex flex-col">
        {/* The fold may rise over the header, but never spills sideways or onto the section below. */}
        <div className="night overflow-x-clip [clip-path:inset(-12rem_0_0_0)]">
          <div className="mx-auto grid w-full max-w-6xl items-center gap-10 px-6 pt-10 pb-20 lg:grid-cols-2 lg:pt-16 lg:pb-28">
            <div className="rise pointer-events-none relative z-10 flex flex-col items-start gap-6 *:pointer-events-auto">
              <h1 className="text-5xl leading-[1.02] font-extrabold tracking-tight sm:text-6xl">
                Approval Desk reads the invoice. You make the call.
              </h1>
              <p className="max-w-md text-lg text-muted">
                Upload a PDF or a photo. It picks out the vendor, dates and totals, says how sure it is of each, and points at
                anything that looks off.
              </p>
              <Link href="/sign-in" className="btn-primary px-6 py-3 text-base">
                Upload your first invoice
                <ArrowRight className="size-5" aria-hidden="true" />
              </Link>
            </div>
            <FoldInvoice />
          </div>
        </div>

        <section className="mx-auto grid w-full max-w-6xl gap-10 px-6 py-24 lg:grid-cols-[2fr_3fr]" aria-labelledby="reading">
          <div className="flex flex-col gap-4">
            <h2 id="reading" className="text-4xl font-bold tracking-tight">
              It tells you when it isn&apos;t sure
            </h2>
            <p className="text-muted">
              Every value comes with a confidence. When something looks wrong, such as more tax than the total, you hear about it
              in plain words.
            </p>
          </div>
          <SampleReading />
        </section>

        <section className="border-y border-line bg-soft" aria-labelledby="care">
          <div className="mx-auto w-full max-w-6xl px-6 py-24">
            <h2 id="care" className="max-w-xl text-4xl font-bold tracking-tight">
              Careful with the paperwork
            </h2>
            <ul className="mt-10 grid gap-4 md:grid-cols-3">
              {PROMISES.map(({ icon: Icon, title, text, wide }) => (
                <li key={title} className={wide ? "md:col-span-2" : ""}>
                  <GlowCard>
                    <Icon className="size-7 text-link" aria-hidden="true" />
                    <h3 className={`mt-5 font-semibold ${wide ? "text-2xl" : "text-lg"}`}>{title}</h3>
                    <p className="mt-1 max-w-md text-muted">{text}</p>
                  </GlowCard>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="mx-auto grid w-full max-w-6xl items-center gap-12 px-6 py-24 lg:grid-cols-2" aria-labelledby="next">
          <div className="flex flex-col items-start gap-4">
            <p className="flex items-center gap-2.5 text-sm font-medium">
              <StatusIndicator state="waiting" />
              Coming next
            </p>
            <h2 id="next" className="text-4xl font-bold tracking-tight">
              Sign-off, with a clock running
            </h2>
            <p className="max-w-lg text-muted">
              Large or doubtful invoices will wait for the right person, remind them, and pass to someone else if nobody
              answers. We&apos;re building it now. The pen already works, so have a go.
            </p>
          </div>
          <SignPad />
        </section>
      </main>

      <footer className="night">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-6 px-6 py-14">
          <p className="font-display text-2xl font-bold">Got an invoice on your desk?</p>
          <Link href="/sign-in" className="btn-primary">
            Get started
          </Link>
        </div>
      </footer>
    </>
  );
}
