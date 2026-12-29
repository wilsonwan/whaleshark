const valueOptions = new Set([
  "--branch",
  "--bundle-uri",
  "--config",
  "--depth",
  "--filter",
  "--jobs",
  "--object-storage-format",
  "--origin",
  "--ref-format",
  "--ref-storage-format",
  "--reference",
  "--reference-if-able",
  "--revision",
  "--separate-git-dir",
  "--server-option",
  "--shallow-exclude",
  "--shallow-since",
  "--template",
  "--upload-pack",
  "--upstream-remote-name",
]);

/** The words of the first command in a text, without their quotes. */
function commandWords(text: string) {
  const words: string[] = [];
  let word: string | null = null;
  let quote: string | null = null;
  for (const sign of text) {
    if (sign === quote) quote = null;
    else if (quote === null && /["']/.test(sign)) {
      quote = sign;
      word ??= "";
    } else if (quote === null && /[;&|]/.test(sign)) break;
    else if (quote === null && /\s/.test(sign)) {
      if (word !== null) words.push(word);
      word = null;
    } else word = (word ?? "") + sign;
  }
  if (word !== null) words.push(word);
  return words.filter((one) => one !== "\\");
}

/** The words after `git clone` or `gh repo clone`, or null for another command. */
function cloneArguments(words: readonly string[]) {
  const is = (at: number, name: string) => words[at]?.toLowerCase() === name;
  if (is(0, "gh")) return is(1, "repo") && is(2, "clone") ? words.slice(3) : null;
  if (!is(0, "git")) return null;
  let at = 1;
  while (words[at]?.startsWith("-")) at += /^-c$/i.test(words[at]!) ? 2 : 1;
  return is(at, "clone") ? words.slice(at + 1) : null;
}

const takesNextWord = (option: string) =>
  valueOptions.has(option) || /^-(?!-)[^bcjou]*[bcjou]$/.test(option);

function firstArgument(words: readonly string[]) {
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    if (word === "--") return words[at + 1];
    if (!word.startsWith("-")) return word;
    if (takesNextWord(word)) at++;
  }
  return undefined;
}

/** What a clone command names: its first argument. Any other text comes back trimmed. */
export function withoutCloneCommand(text: string): string {
  const words = commandWords(text);
  const command = cloneArguments(/^[$%>]$/.test(words[0] ?? "") ? words.slice(1) : words);
  return (command && firstArgument(command)?.trim()) || text.trim();
}
