export const codexAuthor = "Codex";

const mark = /^ {0,3}::([a-zA-Z][\w-]*)\{(.*)\}[ \t]*$/u;
const attribute = /([a-zA-Z_][\w-]*)=("[^"\\]*(?:\\.[^"\\]*)*")(?:[ \t]+|$)/uy;

/** Browser step titles, an empty list for marks without steps, or undefined for ordinary text. */
export function codexMarks(text: string): string[] | undefined {
  if (!text.trimStart().startsWith("::")) return;
  const titles: string[] = [];
  for (const [line] of text.matchAll(/[^\r\n]+/gu)) {
    if (!line.trim()) continue;
    const match = mark.exec(line);
    if (!match) return;
    const attributes = match[2]!.trim();
    attribute.lastIndex = 0;
    let title = "";
    while (attribute.lastIndex < attributes.length) {
      const field = attribute.exec(attributes);
      if (!field) return;
      try {
        const value = JSON.parse(field[2]!) as string;
        if (field[1] === "title") title = value;
      } catch {
        return;
      }
    }
    if (match[1] === "browser-complete" && /\S/u.test(title)) titles.push(title);
  }
  return titles;
}

export function isStoredCodexMark(author: unknown, text: unknown): boolean {
  return author === codexAuthor && typeof text === "string" && codexMarks(text) !== undefined;
}
