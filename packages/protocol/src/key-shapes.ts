/** A kind of key a client recognises in pasted text, and the variable name it suggests. */
export interface KeyShape {
  service: string;
  /** The characters every key of this shape starts with. A mask shows them. */
  prefix: string;
  /** Matches a whole key of this shape, prefix included. */
  pattern: RegExp;
  name: string;
}

/** The longest text `matchKey` looks at, once trimmed. */
export const maxKeyLength = 512;

const token = (prefix: string, body: string) => new RegExp(`^${prefix}${body}$`);
const loose = "[A-Za-z0-9_-]{20,}";
const alphanumeric = (count: string) => `[A-Za-z0-9]{${count}}`;

/** Checked in order: a shape whose prefix starts another's comes after it. */
export const keyShapes: readonly KeyShape[] = [
  {
    service: "OpenRouter",
    prefix: "sk-or-",
    pattern: token("sk-or-", loose),
    name: "OPENROUTER_API_KEY",
  },
  {
    service: "Anthropic",
    prefix: "sk-ant-",
    pattern: token("sk-ant-", loose),
    name: "ANTHROPIC_API_KEY",
  },
  {
    service: "OpenAI",
    prefix: "sk-proj-",
    pattern: token("sk-proj-", loose),
    name: "OPENAI_API_KEY",
  },
  { service: "OpenAI", prefix: "sk-", pattern: token("sk-", loose), name: "OPENAI_API_KEY" },
  {
    service: "GitHub",
    prefix: "ghp_",
    pattern: token("ghp_", alphanumeric("36")),
    name: "GITHUB_TOKEN",
  },
  {
    service: "GitHub",
    prefix: "gho_",
    pattern: token("gho_", alphanumeric("36")),
    name: "GITHUB_TOKEN",
  },
  {
    service: "GitHub",
    prefix: "github_pat_",
    pattern: token("github_pat_", "[A-Za-z0-9_]{22,}"),
    name: "GITHUB_TOKEN",
  },
  {
    service: "GitLab",
    prefix: "glpat-",
    pattern: token("glpat-", "[A-Za-z0-9_-]{20,}"),
    name: "GITLAB_TOKEN",
  },
  {
    service: "AWS",
    prefix: "AKIA",
    pattern: token("AKIA", "[A-Z0-9]{16}"),
    name: "AWS_ACCESS_KEY_ID",
  },
  {
    service: "Google",
    prefix: "AIza",
    pattern: token("AIza", "[A-Za-z0-9_-]{35}"),
    name: "GOOGLE_API_KEY",
  },
  {
    service: "Slack",
    prefix: "xoxb-",
    pattern: token("xoxb-", "[A-Za-z0-9-]{10,}"),
    name: "SLACK_BOT_TOKEN",
  },
  {
    service: "Slack",
    prefix: "xoxp-",
    pattern: token("xoxp-", "[A-Za-z0-9-]{10,}"),
    name: "SLACK_USER_TOKEN",
  },
  {
    service: "Stripe",
    prefix: "sk_live_",
    pattern: token("sk_live_", alphanumeric("16,")),
    name: "STRIPE_SECRET_KEY",
  },
  {
    service: "Stripe",
    prefix: "rk_live_",
    pattern: token("rk_live_", alphanumeric("16,")),
    name: "STRIPE_RESTRICTED_KEY",
  },
  {
    service: "Hugging Face",
    prefix: "hf_",
    pattern: token("hf_", alphanumeric("30,")),
    name: "HF_TOKEN",
  },
  { service: "npm", prefix: "npm_", pattern: token("npm_", alphanumeric("36")), name: "NPM_TOKEN" },
  {
    service: "Groq",
    prefix: "gsk_",
    pattern: token("gsk_", alphanumeric("20,")),
    name: "GROQ_API_KEY",
  },
  {
    service: "xAI",
    prefix: "xai-",
    pattern: token("xai-", alphanumeric("20,")),
    name: "XAI_API_KEY",
  },
];

export interface KeyMatch {
  /** The trimmed text. */
  key: string;
  shape: KeyShape;
}

/** The first shape the trimmed text matches whole, or null. */
export function matchKey(text: string): KeyMatch | null {
  const key = text.trim();
  if (key.length > maxKeyLength) return null;
  const shape = keyShapes.find((each) => each.pattern.test(key));
  return shape ? { key, shape } : null;
}

const maskDots = "••••••••";

/** The key's prefix, eight dots and its last four characters, whatever its length. */
export function maskKey({ key, shape }: KeyMatch): string {
  return shape.prefix + maskDots + key.slice(-4);
}

/** The text with the mask in place of each key in it, wherever the key stands. */
export function hideKeys(text: string): string {
  return text.replace(/[A-Za-z0-9_-]+/g, (word) => {
    const match = matchKey(word);
    return match ? maskKey(match) : word;
  });
}

const filler = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0u1V2w3X4y5Z6";
const fill = (prefix: string, length: number) => prefix + filler.slice(0, length);

/**
 * Pasted texts with the name and mask a client shows for each, or null where none is offered.
 * The keys are built here so that no literal in the repository looks like a real key.
 */
export const keyShapeExamples: readonly {
  text: string;
  name: string | null;
  masked: string | null;
}[] = [
  { text: fill("sk-or-v1-", 40), name: "OPENROUTER_API_KEY", masked: "sk-or-••••••••s9T0" },
  { text: fill("sk-ant-api03-", 40), name: "ANTHROPIC_API_KEY", masked: "sk-ant-••••••••s9T0" },
  { text: fill("sk-proj-", 40), name: "OPENAI_API_KEY", masked: "sk-proj-••••••••s9T0" },
  { text: `  ${fill("sk-", 40)}\n`, name: "OPENAI_API_KEY", masked: "sk-••••••••s9T0" },
  { text: fill("ghp_", 36), name: "GITHUB_TOKEN", masked: "ghp_••••••••q7R8" },
  { text: fill("gho_", 36), name: "GITHUB_TOKEN", masked: "gho_••••••••q7R8" },
  { text: fill("github_pat_", 30), name: "GITHUB_TOKEN", masked: "github_pat_••••••••N4o5" },
  { text: fill("glpat-", 20), name: "GITLAB_TOKEN", masked: "glpat-••••••••i9J0" },
  { text: "AKIA" + "ABCDEFGH23456789", name: "AWS_ACCESS_KEY_ID", masked: "AKIA••••••••6789" },
  { text: fill("AIza", 35), name: "GOOGLE_API_KEY", masked: "AIza••••••••6q7R" },
  { text: fill("xoxb-", 24), name: "SLACK_BOT_TOKEN", masked: "xoxb-••••••••k1L2" },
  { text: fill("xoxp-", 24), name: "SLACK_USER_TOKEN", masked: "xoxp-••••••••k1L2" },
  { text: fill("sk_" + "live_", 24), name: "STRIPE_SECRET_KEY", masked: "sk_live_••••••••k1L2" },
  {
    text: fill("rk_" + "live_", 24),
    name: "STRIPE_RESTRICTED_KEY",
    masked: "rk_live_••••••••k1L2",
  },
  { text: fill("hf_", 34), name: "HF_TOKEN", masked: "hf_••••••••P6q7" },
  { text: fill("npm_", 36), name: "NPM_TOKEN", masked: "npm_••••••••q7R8" },
  { text: fill("gsk_", 40), name: "GROQ_API_KEY", masked: "gsk_••••••••s9T0" },
  { text: fill("xai-", 40), name: "XAI_API_KEY", masked: "xai-••••••••s9T0" },
  { text: "sk-short", name: null, masked: null },
  { text: fill("ghp_", 35), name: null, masked: null },
  { text: "AKIA" + "abcdefgh23456789", name: null, masked: null },
  { text: `${fill("sk-", 40)} and more`, name: null, masked: null },
  { text: `export OPENAI_API_KEY=${fill("sk-", 40)}`, name: null, masked: null },
  { text: `${fill("sk-", 40)}\n${fill("sk-", 40)}`, name: null, masked: null },
  { text: "sk-" + "a".repeat(maxKeyLength), name: null, masked: null },
  { text: "hello world", name: null, masked: null },
  { text: "", name: null, masked: null },
];

/** Texts that hold keys, and what `hideKeys` makes of them. */
export const hiddenKeyExamples: readonly { text: string; hidden: string }[] = [
  {
    text: `Use ${fill("sk-ant-api03-", 40)}, please`,
    hidden: "Use sk-ant-••••••••s9T0, please",
  },
  { text: `export TOKEN="${fill("ghp_", 36)}"`, hidden: 'export TOKEN="ghp_••••••••q7R8"' },
  {
    text: `${fill("hf_", 34)}\n${fill("npm_", 36)}`,
    hidden: "hf_••••••••P6q7\nnpm_••••••••q7R8",
  },
  {
    text: "Read sk-short and 🦈 @src/key-shapes.ts",
    hidden: "Read sk-short and 🦈 @src/key-shapes.ts",
  },
  { text: "", hidden: "" },
];
