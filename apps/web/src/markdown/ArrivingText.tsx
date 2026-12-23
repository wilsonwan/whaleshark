import { createContext, useContext, useState } from "react";

/** Whether text that is drawn for the first time has just been written. */
export const ArrivingContext = createContext(false);

const mostPieces = 12;

/** Text that grows at its end, where new words appear softly. Its layout is that of plain text. */
export function ArrivingText({ text }: { text: string }) {
  const arriving = useContext(ArrivingContext);
  const [held, setHeld] = useState(() => ({ text, starts: arriving ? [0] : [] }));
  let shown = held;
  if (held.text !== text) {
    const starts = text.startsWith(held.text)
      ? [...held.starts, held.text.length].slice(-mostPieces)
      : [];
    shown = { text, starts };
    setHeld(shown);
  }
  const { starts } = shown;
  return (
    <>
      {text.slice(0, starts[0])}
      {starts.map((start, index) => (
        <span key={start} className="arriving-text">
          {text.slice(start, starts[index + 1])}
        </span>
      ))}
    </>
  );
}
