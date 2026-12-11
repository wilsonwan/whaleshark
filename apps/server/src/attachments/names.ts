/** A name for people and for the agent: each `/`, NUL and other control character becomes `_`. */
export function attachmentName(name: string): string {
  return name.replace(/[/\p{Cc}]/gu, "_");
}

/** Linux's longest file name, in bytes. */
export const maxFileNameBytes = 255;

const fallbackFileName = "attachment";

const extension = /\.[^.]{1,16}$/u;

const encoder = new TextEncoder();

/**
 * The name of an attachment's file inside its own folder, from a name `attachmentName` gave: one
 * path component of at most `maxFileNameBytes` bytes of UTF-8, never `.` or `..`. A longer name is cut, and
 * keeps its extension.
 */
export function fileNameOf(name: string): string {
  if (name === "." || name === "..") return fallbackFileName;
  if (encoder.encode(name).length <= maxFileNameBytes) return name;
  const ending = extension.exec(name)?.[0] ?? "";
  let room = maxFileNameBytes - encoder.encode(ending).length;
  let kept = "";
  for (const character of name.slice(0, name.length - ending.length)) {
    room -= encoder.encode(character).length;
    if (room < 0) break;
    kept += character;
  }
  return `${kept}${ending}`;
}
