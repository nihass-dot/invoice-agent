"use client";

import { Signature } from "@/vendor/bencho/Signature";

/** A pen to play with. Nothing drawn here is sent or kept. */
export function SignPad() {
  return (
    <div
      className="flex min-w-0 justify-center"
      style={{ "--card": "#ffffff", "--ink": "#11241c", "--font-ui": "var(--font-geist-sans)", "--signal": "#0a6644" } as React.CSSProperties}
    >
      <div className="copies shrink-0 rounded-[20px] bg-white max-[375px]:scale-90 max-[340px]:scale-80">
        <Signature pen={45} smooth={60} ink="Blue" />
      </div>
    </div>
  );
}
