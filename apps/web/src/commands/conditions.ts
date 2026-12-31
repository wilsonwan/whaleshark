export const descriptions = {
  inTerminal: "Focus is in the terminal",
  inPreview: "Focus is in a web preview",
  inComposer: "Focus is in the message box",
  inTextField: "Focus is in a text field",
  terminalOpen: "The terminal is visible",
  previewOpen: "A web preview is visible",
  sidePanelOpen: "The side panel is visible",
  modelPickerOpen: "The model picker is open",
  usageOpen: "Usage is open",
  agentRunning: "The agent is running",
  composerEmpty: "The message box is empty",
  newSession: "A new session is open",
  onMac: "This device runs macOS",
  inBrowser: "Using a browser",
  inDesktopApp: "Using the desktop app",
  true: "Always true",
  false: "Always false",
};

export type Condition = keyof typeof descriptions;
export type Context = Record<Exclude<Condition, "true" | "false">, boolean>;
export type Rule = ({ name: Condition } | Group) & { not?: boolean };
export interface Group {
  mode: "all" | "any";
  items: Rule[];
}

export function parseRule(text: string): Rule {
  const tokens = text.match(/[a-zA-Z0-9_]+|&&|\|\||\S/g) ?? [];
  let at = 0;
  function take(token: string) {
    if (tokens[at] !== token) return false;
    at++;
    return true;
  }
  function operand(): Rule {
    let not = false;
    while (take("!")) not = !not;
    if (take("(")) {
      const inner = group("any");
      if (!take(")")) throw new Error("Expected a closing parenthesis.");
      return not ? { ...inner, not: !inner.not } : inner;
    }
    const name = tokens[at++];
    if (!name || name === ")" || name === "||" || name === "&&")
      throw new Error("Expected a condition here.");
    if (!Object.hasOwn(descriptions, name))
      throw new Error(`Unknown condition or symbol “${name}”.`);
    return { name: name as Condition, not };
  }
  function group(mode: Group["mode"]): Rule {
    const read = mode === "all" ? operand : () => group("all");
    const items = [read()];
    while (take(mode === "all" ? "&&" : "||")) items.push(read());
    return items.length === 1 ? items[0]! : { mode, items };
  }
  const result = group("any");
  if (at !== tokens.length) throw new Error(`Unexpected “${tokens[at]}”. Expected && or ||.`);
  return result;
}

export function ruleText(rule: Rule, nested = false): string {
  const prefix = rule.not ? "!" : "";
  if ("name" in rule) return prefix + rule.name;
  const body = rule.items
    .map((item) => ruleText(item, true))
    .join(rule.mode === "all" ? " && " : " || ");
  return prefix + ((nested || rule.not) && body ? "(" + body + ")" : body);
}

export function applies(rule: Rule, context: Context): boolean {
  const value =
    "name" in rule
      ? rule.name === "true" || (rule.name !== "false" && context[rule.name])
      : rule.mode === "all"
        ? rule.items.every((item) => applies(item, context))
        : rule.items.some((item) => applies(item, context));
  return rule.not ? !value : value;
}

export function readRule(when: string): Rule | undefined {
  try {
    return parseRule(when);
  } catch {
    return undefined;
  }
}

const variables = [
  "terminalOpen",
  "previewOpen",
  "sidePanelOpen",
  "modelPickerOpen",
  "usageOpen",
  "agentRunning",
  "composerEmpty",
  "newSession",
  "onMac",
  "inBrowser",
] as const;

export function canMeet(terminal: boolean, left?: string, right?: string) {
  if (!left && !right) return true;
  const rules = [left, right].map((text) => readRule(text ?? "true"));
  const names = variables.filter((key) =>
    [left, right].some(
      (text) => text?.includes(key) || (key === "inBrowser" && text?.includes("inDesktopApp")),
    ),
  );
  for (const focus of terminal
    ? ["terminal"]
    : ["other", "text", "composer", "preview", "address"]) {
    const context: Context = {
      inTerminal: terminal,
      inComposer: focus === "composer",
      inPreview: focus === "preview" || focus === "address",
      inTextField: ["text", "composer", "address"].includes(focus),
      terminalOpen: terminal,
      previewOpen: true,
      sidePanelOpen: false,
      modelPickerOpen: false,
      usageOpen: false,
      agentRunning: false,
      composerEmpty: false,
      newSession: false,
      onMac: false,
      inBrowser: false,
      inDesktopApp: true,
    };
    for (let mask = 0; mask < 2 ** names.length; mask++) {
      names.forEach((key, index) => {
        context[key] = !!(mask & (1 << index));
      });
      context.inDesktopApp = !context.inBrowser;
      if (
        (terminal && !context.terminalOpen) ||
        (context.inPreview && !context.previewOpen) ||
        (context.newSession && (context.agentRunning || context.usageOpen)) ||
        (context.usageOpen && (context.agentRunning || context.composerEmpty))
      )
        continue;
      if (rules.every((rule) => rule && applies(rule, context))) return true;
    }
  }
  return false;
}
