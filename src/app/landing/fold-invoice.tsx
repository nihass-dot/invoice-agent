"use client";

import { useState } from "react";
import { FoldingBill } from "@/vendor/bencho/FoldingBill";

/** Our sample invoice, drawn as dark ink on white for the sheet to print. */
function invoiceArt(): string {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 437;
  const g = canvas.getContext("2d");
  if (!g) return "";
  const sans = getComputedStyle(document.body).fontFamily;
  const display = getComputedStyle(document.querySelector("h1") ?? document.body).fontFamily;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, 1024, 437);
  g.fillStyle = "#000";
  const text = (value: string, x: number, y: number, font: string, align: CanvasTextAlign = "left") => {
    g.font = font;
    g.textAlign = align;
    g.fillText(value, x, y);
  };
  text("INVOICE", 62, 118, `800 76px ${display}`);
  text("No. 2041", 962, 88, `600 30px ${sans}`, "right");
  text("Due 14 January", 962, 126, `400 26px ${sans}`, "right");
  g.fillRect(62, 152, 900, 4);
  const rows = [
    ["Oak shelving, 12 units", "1,440.00"],
    ["Delivery", "85.00"],
    ["VAT 21%", "320.25"],
  ];
  rows.forEach(([name, amount], index) => {
    const y = 206 + index * 48;
    text(name, 62, y, `400 30px ${sans}`);
    text(amount, 962, y, `400 30px ${sans}`, "right");
  });
  g.fillRect(62, 326, 900, 2);
  text("Total EUR", 62, 382, `700 40px ${sans}`);
  text("1,845.25", 962, 384, `800 50px ${display}`, "right");
  return canvas.toDataURL();
}

export function FoldInvoice() {
  const [flat, setFlat] = useState(false);

  if (flat) {
    return (
      <div className="copies mx-auto w-full max-w-sm rounded-xl bg-canary p-6 text-on-accent" aria-hidden="true">
        <p className="font-display text-3xl font-extrabold">INVOICE</p>
        <p className="mt-8 flex justify-between font-semibold">
          <span>Total EUR</span>
          <span>1,845.25</span>
        </p>
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-[36rem]">
      <div aria-hidden="true">
        <FoldingBill print="Print" art={invoiceArt} stiffness={30} settle={10} onFail={() => setFlat(true)} />
      </div>
      <p className="relative text-center text-sm text-muted">Go on, grab a corner and fold it.</p>
    </div>
  );
}
