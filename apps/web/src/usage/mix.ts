/** Writes a number of tokens short, such as "1.23M". */
export const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 2,
});

/** The kinds of tokens, by the names and colours that they have everywhere. */
export const mix = [
  { key: "input", label: "Input", color: "var(--usage-input)" },
  { key: "output", label: "Output", color: "var(--usage-output)" },
  { key: "cacheRead", label: "Cache read", color: "var(--usage-cache-read)" },
  { key: "cacheWrite", label: "Cache write", color: "var(--usage-cache-write)" },
] as const;
