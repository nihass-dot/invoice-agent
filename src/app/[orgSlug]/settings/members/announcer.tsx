"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { focusIsLost } from "../../../arrival";

const Announce = createContext<(text: string) => void>(() => {});

// The page has more than one line. Only the newest result may take the focus, or an older one would take it instead.
let newest = 0;

/** Says a result in the line above the list. Works after the row that asked has gone. */
export const useAnnounce = () => useContext(Announce);

/**
 * A list with a line for results above it. The line is always there, so a screen reader hears it change. When the control
 * that was used has gone with its row (removed, revoked), the line takes the focus, which would otherwise be lost.
 */
export function Announcer({ testId, children }: { testId: string; children: React.ReactNode }) {
  const [message, setMessage] = useState({ text: "", id: 0 });
  const line = useRef<HTMLParagraphElement>(null);
  const settled = useRef(0);
  const announce = useCallback((text: string) => setMessage({ text, id: ++newest }), []);

  // After every render: the row can go later than the message arrives, when the new list does. Once for each message.
  useEffect(() => {
    if (message.id !== newest || settled.current === message.id || !focusIsLost()) return;
    settled.current = message.id;
    line.current?.focus();
  });

  return (
    <Announce value={announce}>
      <p ref={line} role="status" tabIndex={-1} className={message.text ? "text-sm" : "sr-only"} data-testid={testId}>
        {/* A new element each time, so the same words twice are said twice. */}
        <span key={message.id}>{message.text}</span>
      </p>
      {children}
    </Announce>
  );
}
