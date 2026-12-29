/**
 * A Markdown heading that reads as the name when it is drawn. Only what Markdown would take for
 * something else gets a backslash.
 */
export function readmeHeading(name: string): string {
  const escaped = name
    .replace(/[\\`*[<~]/g, "\\$&")
    .replace(/&(?=#?[\p{L}\p{N}]+;)/gu, "\\&")
    .replace(/(?<![\p{L}\p{M}\p{N}_])_+|_+(?![\p{L}\p{M}\p{N}_])/gu, (run) =>
      run.replaceAll("_", "\\_"),
    )
    .replace(/(?<=^|[ \t])#(?=#*[ \t]*$)/, "\\#");
  return `# ${escaped}\n`;
}
