export interface Surroundings {
  /** The project's folder and the session's own one. */
  folders: readonly string[];
  home: string;
}

const placeMark = "[a path]";
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
const wholeName = "(?![\\w.-])";
const alone = "(?<![\\w.~-])";
/** Where people keep what is theirs, on every system that a session may speak of. */
const usual = [
  "~(?:[a-z_][\\w.-]{0,31})?/",
  "(?:\\$HOME|\\$\\{HOME\\}|%USERPROFILE%)(?=[/\\\\])",
  "/(?:home|Users|root|mnt|media|srv|Volumes|run/user|run/media|var/home)/",
  "[A-Za-z]:[\\\\/]{1,2}Users[\\\\/]",
];
const closers: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "<": ">",
  "“": "”",
  "‘": "’",
  "«": "»",
};
const quotes = "\"'`";

/** Follows what is quoted on a line, for the ends of paths that are not alone in their quotes. */
class Quoted {
  #at = 0;
  /** The backtick or double quote that is open, or nothing. */
  open = "";

  readTo(text: string, end: number): void {
    for (; this.#at < end; this.#at++) {
      const character = text[this.#at] as string;
      if (character === "\n" || character === "\r" || character === this.open) this.open = "";
      else if (!this.open && (character === "`" || character === '"')) this.open = character;
    }
  }
}

/** Where the path ends that starts at `from`: at the end of its quotes or brackets, or its line. */
function endOf(text: string, open: string, around: string, from: number): number {
  const close = closers[open] ?? (open && quotes.includes(open) ? open : undefined);
  let depth = 0;
  let at = from;
  for (; at < text.length; at++) {
    const character = text[at] as string;
    if (character === "\n" || character === "\r" || character === around) break;
    if (character === close) {
      const isInWord = open === "'" && /\w/.test(text[at + 1] ?? "");
      if (depth === 0 && !isInWord) break;
      if (depth) depth--;
    } else if (close !== open && character === open) depth++;
  }
  return at;
}

/**
 * Leaves out where on the computer the project is, and every path to something else of a person. A
 * path may hold spaces, so one that nothing closes takes the rest of its line, or of the code or quote around it, with it.
 */
export function withoutPlaces(text: string, { folders, home }: Surroundings): string {
  const own = [...folders].filter(({ length }) => length > 1).sort((a, b) => b.length - a.length);
  for (const folder of own)
    text = text.replace(new RegExp(`${escaped(folder)}(?:/|${wholeName})`, "g"), (found) =>
      found.endsWith("/") ? "" : ".",
    );
  const beside = own.map((folder) => folder.slice(0, folder.lastIndexOf("/")));
  const places = [
    ...(home.length > 1 ? [escaped(home) + wholeName] : []),
    ...beside.filter(({ length }) => length > 1).map((each) => alone + escaped(each) + wholeName),
    ...usual.map((each) => alone + each),
  ];
  const start = new RegExp(`(?:file://)?(?:${places.join("|")})`, "g");
  let clean = "";
  let copied = 0;
  const quoted = new Quoted();
  for (let found = start.exec(text); found; found = start.exec(text)) {
    clean += text.slice(copied, found.index) + placeMark;
    quoted.readTo(text, found.index);
    const before = text[found.index - 1] ?? "";
    copied = endOf(text, before, quoted.open, found.index + found[0].length);
    start.lastIndex = copied;
  }
  return clean + text.slice(copied);
}

/** A text that still grows, without an end that may turn out to be one of the places. */
export function withoutStartOfPlace(text: string, { folders, home }: Surroundings): string {
  let held = 0;
  for (const place of [...folders, home])
    for (let length = place.length - 1; length > held; length--)
      if (text.endsWith(place.slice(0, length))) held = length;
  return text.slice(0, text.length - held);
}
