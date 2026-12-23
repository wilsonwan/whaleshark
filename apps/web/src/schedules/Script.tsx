import { hiddenRanges, Revealed } from "../ui/Revealed";

export function hidden(text: string) {
  return Array.from(text).some((c) => {
    const n = c.charCodeAt(0);
    return (
      (n !== 10 && (n < 32 || (n >= 127 && n <= 159))) ||
      hiddenRanges.some(([a, b]) => a <= n && n <= b)
    );
  });
}

export function ScriptText({ text }: { text: string }) {
  return (
    <pre className="font-code text-code whitespace-pre-wrap wrap-anywhere">
      <Revealed text={text} controls />
    </pre>
  );
}

/** The first line of a script that says something. */
export const firstLine = (text: string) =>
  text
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#!")) ?? "";
