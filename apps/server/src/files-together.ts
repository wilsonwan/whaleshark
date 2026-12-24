import type { RequestDetails, SessionLine } from "@whaleshark/protocol";

/** What an open request does with files when it does nothing else. */
export interface RequestFiles {
  does: "Read" | "Edit";
  paths: readonly string[];
  outside: boolean;
}

/** Undefined when the apps ask the request on a card of its own. */
export function requestFiles(details: RequestDetails): RequestFiles | undefined {
  if (details.kind !== "approval" || details.more !== undefined) return undefined;
  const { reads, edits, subject, choices, outside = false } = details;
  if (choices.filter(({ allows }) => !allows).length !== 1) return undefined;
  if (!choices.some(({ allows, reach }) => allows && reach === "once")) return undefined;
  if (reads !== undefined) return { does: "Read", paths: [reads], outside };
  if (!edits || subject.kind !== "edit") return undefined;
  return { does: "Edit", paths: subject.changes.map(({ path }) => path), outside };
}

/** The line for the open requests that the apps ask as one with the first of them. */
export function filesLine(
  open: Iterable<{ files?: RequestFiles | undefined }>,
): SessionLine | undefined {
  const [first, ...rest] = [...open].map(({ files }) => files);
  if (!first) return undefined;
  const group = [first, ...rest.filter((files) => files?.does === first.does)] as RequestFiles[];
  const files = new Set(group.flatMap(({ paths }) => paths)).size;
  if (group.length < 2 || files < 2) return undefined;
  const where = group.every(({ outside }) => outside) ? " outside the project" : "";
  return {
    kind: "request",
    text: `${first.does} ${files.toLocaleString("en-GB")} files${where}?`,
    files,
  };
}
