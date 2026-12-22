import type { ReactNode } from "react";

/**
  The bidirectional control and zero-width characters that could make text read as other text,
  as ranges of code points.
*/
export const hiddenRanges = [
  [0x061c, 0x061c],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
] as const;

const isHidden = (code: number) => hiddenRanges.some(([low, high]) => code >= low && code <= high);

/** "U+202E" for U+202E. */
export function codePointName(character: string): string {
  const code = character.codePointAt(0) ?? 0;
  return `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
}

/**
  The mark is drawn from its attribute, so the element's text, and so what a copy takes, stays
  the original character. Isolation keeps a bidirectional control inside the mark.
*/
function HiddenMark({ character }: { character: string }) {
  return (
    <span
      data-hidden-character={codePointName(character)}
      className="inline-block rounded-mark bg-fill-strong px-0.5 font-code text-muted [unicode-bidi:isolate] before:content-[attr(data-hidden-character)]"
    >
      {character}
    </span>
  );
}

/** Text with each hidden character drawn as a mark holding its code point. */
export function Revealed({
  text,
  controls = false,
  ignorables = false,
}: {
  text: string;
  controls?: boolean;
  ignorables?: boolean;
}): ReactNode {
  const parts: ReactNode[] = [];
  let start = 0;
  let index = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    const markControl = controls && code !== 10 && (code < 32 || (code >= 127 && code <= 159));
    if (
      markControl ||
      isHidden(code) ||
      (ignorables && /\p{Default_Ignorable_Code_Point}/u.test(character))
    ) {
      if (index > start) parts.push(text.slice(start, index));
      parts.push(<HiddenMark key={index} character={character} />);
      start = index + character.length;
    }
    index += character.length;
  }
  if (start === 0) return text;
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}
