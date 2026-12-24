import { matchKey } from "@whaleshark/protocol";
import { GivenSecrets, secretMark, type ScrubOptions } from "../given-secrets.ts";
import type { SessionClock } from "../timeline.ts";

const keepMs = 5000;
/** No word that a person reads is this long, and a check of one costs a hash for each character. */
const longestRun = 512;
const tokenRun = /[A-Za-z0-9_-]{43,}/g;

const privateKey = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;
const privateKeyEnd = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;

const forms: readonly [RegExp, string][] = [
  [
    /\b(gh[surp]_|github_pat_|glpat-|xox[a-z]-|xapp-|dop_v1_|shpat_|SG\.)[\w.-]{16,200}/g,
    secretMark,
  ],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, secretMark],
  [/\beyJ[\w-]{10,2000}\.eyJ[\w-]{10,4000}\.[\w-]{10,2000}/g, secretMark],
  [/\b(Bearer|Basic) [\w.~+/=-]{16,2000}/gi, `$1 ${secretMark}`],
  [/([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{0,200}:)[^\s/@]{1,500}@/gi, `$1${secretMark}@`],
  [
    /\b([A-Z0-9_]{0,60}(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]{0,60}\s?[=:]\s?)["']?[^\s"']{6,500}["']?/g,
    `$1${secretMark}`,
  ],
];

function hidePrivateKeys(text: string): string {
  let clean = "";
  for (;;) {
    const start = privateKey.exec(text);
    if (!start) return clean + text;
    clean += text.slice(0, start.index) + secretMark;
    const rest = text.slice(start.index + start[0].length);
    const end = privateKeyEnd.exec(rest);
    if (!end) return clean;
    text = rest.slice(end.index + end[0].length);
  }
}

export interface Hiding {
  clock: Pick<SessionClock, "now">;
  /** Every secret value that the server keeps: variables, API keys, and those of MCP servers. */
  known: () => readonly string[];
  /** Hides what was handed to an agent of any session. */
  given: (text: string, options?: ScrubOptions) => string;
  isToken: (text: string) => boolean;
}

/** Leaves secrets that the server can recognise out of a text. It is a help and no promise. */
export class Hider {
  readonly #options: Hiding;
  #known = new GivenSecrets();
  #read = Number.NEGATIVE_INFINITY;

  constructor(options: Hiding) {
    this.#options = options;
  }

  /** Of a text that `grows` it leaves out an end that may turn out to be a secret. */
  hide(text: string, { grows = false } = {}): string {
    const { clock, known, given, isToken } = this.#options;
    const now = clock.now();
    if (Math.abs(now - this.#read) >= keepMs) {
      this.#read = now;
      this.#known = new GivenSecrets();
      this.#known.addVariables(0, known());
    }
    const cut = { cut: grows };
    let clean = this.#known.scrub(given(grows ? settled(text) : text, cut), cut);
    clean = clean.replace(tokenRun, (run) =>
      run.length > longestRun || isToken(run) ? secretMark : run,
    );
    clean = hidePrivateKeys(clean);
    clean = clean.replace(/[A-Za-z0-9_-]+/g, (word) => (matchKey(word) ? secretMark : word));
    for (const [form, mark] of forms) clean = clean.replace(form, mark);
    return clean;
  }
}

/** The start of a text that still grows, without the last word, which may not be whole. */
export function settled(text: string): string {
  let end = text.length;
  for (; end > 0; end--) {
    const code = text.charCodeAt(end - 1);
    if (code <= 0x20 || code >= 0x7f) break;
  }
  return text.slice(0, end);
}
