const ones = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const scales = ["", "thousand", "million", "billion", "trillion"];
const ordinalWords: Readonly<Record<string, string>> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

function belowThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundreds) parts.push(`${ones[hundreds]} hundred`);
  if (rest >= 20)
    parts.push(tens[Math.floor(rest / 10)]! + (rest % 10 ? `-${ones[rest % 10]}` : ""));
  else if (rest || !hundreds) parts.push(ones[rest]!);
  return parts.join(" ");
}

/** A whole number from 0 up to a quadrillion in words; digit by digit past that. */
export function cardinal(digits: string): string {
  const trimmed = digits.replace(/^0+(?=\d)/, "");
  if (trimmed.length > 15) return spellDigits(digits);
  let n = Number(trimmed);
  if (n === 0) return "zero";
  const groups: string[] = [];
  for (let scale = 0; n > 0; scale++, n = Math.floor(n / 1000)) {
    const group = n % 1000;
    if (group) groups.unshift(belowThousand(group) + (scales[scale] ? ` ${scales[scale]}` : ""));
  }
  return groups.join(" ");
}

export function spellDigits(digits: string): string {
  return Array.from(digits, (digit) => ones[Number(digit)]).join(" ");
}

export function ordinal(digits: string): string {
  const words = cardinal(digits);
  return words.replace(/([a-z]+)$/, (last) => {
    if (ordinalWords[last]) return ordinalWords[last];
    if (last.endsWith("y")) return `${last.slice(0, -1)}ieth`;
    return `${last}th`;
  });
}

/** A four-digit year as people say it: nineteen eighty-four, two thousand five, twenty twenty-six. */
export function year(digits: string): string {
  const n = Number(digits);
  const high = Math.floor(n / 100);
  const low = n % 100;
  if (n >= 2000 && n < 2010) return cardinal(digits);
  if (low === 0) return `${cardinal(String(high))} hundred`;
  return `${cardinal(String(high))} ${low < 10 ? `oh ${ones[low]}` : cardinal(String(low))}`;
}

/** Digits read in words: separators of thousands dropped, a decimal part read digit by digit. */
export function numberWords(text: string): string {
  const [whole = "", fraction] = text.replace(/,(?=\d{3}\b)/g, "").split(".");
  const words = cardinal(whole || "0");
  return fraction ? `${words} point ${spellDigits(fraction)}` : words;
}
