import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { BrandMark } from "./brand-mark";
import { FoldInvoice } from "./landing/fold-invoice";
import { SampleReading } from "./landing/sample-reading";
import { SignPad } from "./landing/sign-pad";

// Every claim here is something the product does today (spec 010).
const PROMISES = [
  {
    title: "Only your organization sees your files",
    text: "The database enforces that for every request, not just the pages.",
  },
  {
    title: "The same bill is caught twice",
    text: "An identical file is refused. A new scan with the same vendor, number and total goes to a person.",
  },
  { title: "Files are checked", text: "A file has to really be a PDF, PNG or JPEG, whatever its name says." },
  { title: "An invoice can be read again", text: "If a reading looks wrong, ask for another one. Each invoice can be read up to three times." },
  { title: "Download links expire", text: "A link stops working after a minute, so an old forwarded one is no use to anyone." },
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
              <h1 className="text-5xl leading-[1.02] font-semibold tracking-tight sm:text-6xl">
                Invoices read, checked and signed off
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
            <h2 id="reading" className="text-4xl font-semibold tracking-tight">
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
          <div className="mx-auto grid w-full max-w-6xl gap-10 px-6 py-24 lg:grid-cols-[2fr_3fr]">
            <h2 id="care" className="text-4xl font-semibold tracking-tight">
              Careful with the paperwork
            </h2>
            <ul className="border-t border-foreground">
              {PROMISES.map(({ title, text }) => (
                <li key={title} className="grid gap-x-8 gap-y-1 border-b border-line py-5 sm:grid-cols-2">
                  <h3 className="font-semibold">{title}</h3>
                  <p className="text-muted">{text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="mx-auto grid w-full max-w-6xl items-center gap-12 px-6 py-24 lg:grid-cols-2" aria-labelledby="sign-off">
          <div className="flex flex-col items-start gap-4">
            <h2 id="sign-off" className="text-4xl font-semibold tracking-tight">
              Sign-off, with a clock running
            </h2>
            <p className="max-w-lg text-muted">
              Large or doubtful invoices wait for a person. Each has a deadline, the most urgent come first, and the invoice
              keeps a record of who decided and why. Try the pen: nothing you draw is sent or kept.
            </p>
          </div>
          <SignPad />
        </section>
      </main>

      <footer className="night">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-6 px-6 py-14">
          <p className="font-display text-2xl font-semibold">Got an invoice on your desk?</p>
          <Link href="/sign-in" className="btn-primary">
            Upload your first invoice
          </Link>
        </div>
      </footer>
    </>
  );
}
