import { mediaTypeFor } from "./media.ts";
import { maxPathLength } from "./paths.ts";

export function unescaped(address: string) {
  return address.replaceAll(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      return run;
    }
  });
}

/** A file that a text names, with the line it points at. */
export interface FileName {
  name: string;
  line?: number;
}

/** A piece of a text. The pieces of a text together are the text. */
export interface NamedPiece {
  text: string;
  file?: FileName;
}

const lineAfterColon = /:([1-9]\d{0,8})(?:[:-]\d+)*$/;
const lineAfterHash = /#L([1-9]\d{0,8})(?:[-C][^/]*)?$/;
const longestName = 1000;
const words = /[^\s"'`“”‘’«»<>|*]+/g;
const opening = /^[([{]+/;
const closing = /[)\]},.;:!?…]+$/;
const extension = /[^/\\]\.[A-Za-z][A-Za-z0-9_]{0,11}$/;
const folderThenName = /[/\\][^/\\]+$/;
const codeName = /^\.?[A-Za-z][\w-]*$/;

function fileIn(word: string, allowBare: boolean): FileName | undefined {
  if (word.length > longestName || /^[a-z][a-z0-9+.-]+:\/\/|^www\.|^mailto:/i.test(word)) return;
  const line = lineAfterColon.exec(word) ?? lineAfterHash.exec(word);
  const name = line ? word.slice(0, line.index) : word;
  if (
    !extension.test(name) &&
    !(name.lastIndexOf(".") > 0 && mediaTypeFor(name)) &&
    !folderThenName.test(name) &&
    !(allowBare && codeName.test(name))
  )
    return;
  return line ? { name, line: Number(line[1]) } : { name };
}

/**
 * Splits a text at the words that look like the name of a file. Whether there is such a file is not
 * known here. With `code`, a word by itself without an ending counts too, such as `Makefile`.
 * In terminal output it can also stand beside other words.
 */
export function namedPieces(text: string, code: boolean | "terminal" = false): NamedPiece[] {
  const pieces: NamedPiece[] = [];
  let from = 0;
  for (const match of text.matchAll(words)) {
    if (match[0].length > longestName) continue;
    if (text[match.index - 1] === "<" && /^\/[A-Za-z][\w.:-]*$/.test(match[0])) continue;
    const start = match.index + (opening.exec(match[0])?.[0].length ?? 0);
    const open = match[0].slice(start - match.index);
    const word = extension.test(open) ? open : open.replace(closing, "");
    const file = fileIn(word, code === "terminal" || (code && match[0] === text));
    if (!file) continue;
    if (start > from) pieces.push({ text: text.slice(from, start) });
    pieces.push({ text: word, file });
    from = start + word.length;
  }
  if (from < text.length || pieces.length === 0) pieces.push({ text: text.slice(from) });
  return pieces;
}

/** The file on the session's computer that the address of a link names, or null for any other address. */
export function linkedFile(address: string): FileName | null {
  const local = address.replace(/^file:\/\/(?:localhost)?(?=\/)/i, "");
  const line = lineAfterColon.exec(local) ?? lineAfterHash.exec(local);
  const path = (line ? local.slice(0, line.index) : local).replace(/#[^/]*$/, "");
  if (!path || path.startsWith("//") || /^www\./i.test(path)) return null;
  if (/^[a-z][a-z0-9+.-]+:/i.test(path)) return null;
  const name = unescaped(path).replace(/^\/(?=[a-z]:)/i, "");
  const absolute = name.startsWith("/") || /^[a-z]:[/\\]/i.test(name);
  if (/\p{Cc}/u.test(name)) return null;
  if (absolute ? Array.from(name).length > maxPathLength : path.length > longestName) return null;
  return line ? { name, line: Number(line[1]) } : { name };
}
