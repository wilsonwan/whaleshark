/** How an agent names itself where it credits itself in a commit or a pull request. */
interface Credit {
  /** The addresses it uses for itself in `Co-authored-by`. */
  addresses?: readonly string[];
  /** Its accounts on GitHub, whose addresses there hold the name of the account. */
  accounts?: readonly string[];
  /** Names that mean only the product, and never a person. */
  names?: readonly string[];
  /** The beginnings of its links, without the scheme. */
  links?: readonly string[];
}

const credits: Record<string, Credit> = {
  claudecode: {
    addresses: ["noreply@anthropic.com"],
    accounts: ["claude[bot]"],
    names: ["Claude Code"],
    links: ["claude.com/claude-code", "claude.ai/code"],
  },
  codex: {
    addresses: ["noreply@openai.com", "codex@openai.com"],
    accounts: ["chatgpt-codex-connector[bot]"],
    names: ["Codex", "Codex CLI", "OpenAI Codex"],
    links: ["openai.com/codex", "chatgpt.com/codex", "github.com/openai/codex"],
  },
  opencode: {
    addresses: ["noreply@opencode.ai"],
    accounts: ["opencode-agent[bot]"],
    names: ["OpenCode"],
    links: ["opencode.ai"],
  },
  copilot: {
    addresses: ["copilot@github.com"],
    accounts: ["Copilot", "copilot-swe-agent[bot]"],
    names: ["Copilot", "GitHub Copilot", "Copilot CLI", "GitHub Copilot CLI"],
    links: ["github.com/features/copilot", "github.com/copilot"],
  },
  grok: {
    addresses: ["noreply@x.ai", "grok@x.ai"],
    names: ["Grok", "Grok Build"],
    links: ["x.ai/grok", "grok.com"],
  },
  antigravity: {
    addresses: ["noreply@google.com"],
    accounts: ["gemini-cli", "gemini-cli[bot]", "gemini-code-assist[bot]"],
    names: ["Antigravity", "Google Antigravity", "Gemini CLI"],
    links: ["antigravity.google", "github.com/google-gemini/gemini-cli"],
  },
  cursor: {
    addresses: ["cursoragent@cursor.com"],
    accounts: ["cursoragent", "cursor[bot]"],
    names: ["Cursor", "Cursor Agent"],
    links: ["cursor.com", "cursor.sh"],
  },
};

const lower = (text: string) => text.toLowerCase();
const every = (part: keyof Credit) =>
  Object.values(credits).flatMap((credit) => (credit[part] ?? []).map(lower));

const addresses = new Set(every("addresses"));
const accounts = new Set(every("accounts"));
const names = new Set(every("names"));
const links = every("links");

const coAuthor = /^\s*co-authored-by:(.*)\r?$/iu;
const gitHubAddress = /^(?:\d+\+)?(.+)@users\.noreply\.github\.com$/u;
const generated =
  /^[^\p{L}\p{N}]*(?:(?:this|the) (?:commit|change|pull request|pr|description|message|text) (?:was|is) )?(?:co-)?(?:generated|made|created|written) (?:with|by|using) (.*[^\s.!*_])[\s.!*_]*$/iu;
const link = /^\[([^\]]+)\]\(([^()\s]+)\)$/u;
const named = /^(.+?)(?: \(([^()\s]+)\)|: (https?:\/\/\S+))?$/u;

function isAgentAddress(address: string) {
  const [, account] = gitHubAddress.exec(address) ?? [];
  return addresses.has(address) || (account !== undefined && accounts.has(account));
}

function isAgentLink(url: string) {
  const place = url.replace(/^https?:\/\/(?:www\.)?/u, "");
  return links.some(
    (start) => place.startsWith(start) && !/^[\p{L}\p{N}.-]/u.test(place.slice(start.length)),
  );
}

function creditsAgent(line: string) {
  const address = coAuthor
    .exec(line)?.[1]
    ?.split(/[\s<>]/u)
    .findLast(Boolean);
  if (address !== undefined) return isAgentAddress(lower(address));
  const maker = generated.exec(line)?.[1];
  if (maker === undefined) return false;
  const [, name, url] = link.exec(maker) ?? named.exec(maker) ?? [];
  return names.has(lower(name ?? "")) || (url !== undefined && isAgentLink(lower(url)));
}

/**
 * The text without the lines that credit an agent, or undefined when it has none. Everything else
 * stays as it is, apart from empty lines that such a line leaves at the end.
 */
export function withoutAgentCredit(text: string): string | undefined {
  const lines = text.split("\n");
  const last = lines.findLastIndex(creditsAgent);
  if (last < 0) return;
  const rest = lines.filter((line) => !creditsAgent(line));
  if (lines.slice(last + 1).some((line) => line.trim())) return rest.join("\n");
  while (rest.length && !rest.at(-1)!.trim()) rest.pop();
  return rest.join("\n").replace(/\r$/u, "");
}
