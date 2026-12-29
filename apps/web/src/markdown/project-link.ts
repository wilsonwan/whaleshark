import { missionIdSchema } from "@whaleshark/protocol";

/** What every link to a project begins with. After it comes the id of the project alone. */
export const projectAddress = "whaleshark://project/";

/** The address that leads to a project in each app that reaches the computer that has it. */
export const projectLink = (id: string) => projectAddress + id;

/** The id of the project that a link leads to, or null for any other text. */
export function linkedProject(address: string): string | null {
  if (!address.startsWith(projectAddress)) return null;
  const { success, data } = missionIdSchema.safeParse(
    address.slice(projectAddress.length).replace(/\/$/, ""),
  );
  return success ? data : null;
}

const scheme = "whaleshark:";

/** In a text, what goes on as an address would is a longer one, and so no link. */
const inText = String.raw`(?<![\p{L}\p{N}_+.-])${projectAddress}[A-Za-z0-9_-]{22}/?(?![\p{L}\p{N}_/-]|[?#.:@%&=+~]+[\p{L}\p{N}])`;
const everyLink = new RegExp(inText, "gu");
const linkHere = new RegExp(inText, "uy");

/** How much of a link to a project comes after its scheme, which ends at `at` in the text. */
export function lengthAfterScheme(text: string, at: number): number {
  linkHere.lastIndex = at - scheme.length;
  const link = linkHere.exec(text);
  return link ? link[0].length - scheme.length : 0;
}

/** Cuts a text that is no Markdown where the links to projects in it begin and end. */
export function projectPieces(text: string): { text: string; project: string | null }[] {
  const pieces: { text: string; project: string | null }[] = [];
  let start = 0;
  for (const { 0: link, index } of text.matchAll(everyLink)) {
    if (index > start) pieces.push({ text: text.slice(start, index), project: null });
    pieces.push({ text: link, project: linkedProject(link) });
    start = index + link.length;
  }
  if (start < text.length) pieces.push({ text: text.slice(start), project: null });
  return pieces;
}
