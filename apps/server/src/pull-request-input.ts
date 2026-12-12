import { prefix } from "./session-title.ts";

export const maxProposalFiles = 300;
export const maxProposalCommits = 100;

export interface Comparison {
  commits: { subject: string; body: string }[];
  files: {
    path: string;
    change: string;
    read: (wantPatch: boolean) => Promise<{
      counts?: { added: number; removed: number };
      patch?: string;
      omitted?: string;
    }>;
  }[];
  total: number;
  more: boolean;
  cut: boolean;
}

function clean(text: string) {
  return text.replace(/\p{Cs}/gu, "�").replace(/(?![\t\n])\p{Cc}/gu, "");
}

function fitBytes(text: string) {
  const budget = 192 * 1024;
  if (Buffer.byteLength(JSON.stringify(text)) <= budget) return text;
  let bytes = 2;
  let end = 0;
  for (const point of text) {
    bytes += Buffer.byteLength(JSON.stringify(point)) - 2;
    if (bytes > budget) break;
    end += point.length;
  }
  return text.slice(0, end);
}

export async function proposalInput(
  request: string,
  branch: string,
  base: string,
  comparison: Comparison,
) {
  let cut = false;
  function take(text: string, limit: number) {
    const part = limit > 0 ? prefix(text, limit) : "";
    if (part.length !== text.length) cut = true;
    return clean(part);
  }
  const first = take(request, 2000);
  const separator = "\nBase ";
  const names =
    take(branch, 600 - separator.length - Array.from(base).length) + separator + clean(base);
  const subjects: string[] = [];
  let history = "";
  for (const { subject, body } of comparison.commits.slice(0, maxProposalCommits)) {
    const line = take(subject, 200);
    subjects.push(
      prefix(subject, 200)
        .replace(/\p{Cc}/gu, " ")
        .trim(),
    );
    history += (history ? "\n\n" : "") + line + (body ? "\n" + take(body, 1000) : "");
  }
  if (comparison.commits.length > maxProposalCommits) cut = true;
  const before =
    "Request\n" + first + "\nBranch\n" + names + "\nCommits\n" + take(history, 12000) + "\nFiles\n";
  let list = "";
  let patch = "";
  let patchRoom = 39400;
  let listed = 0;
  function more(count: number) {
    if (comparison.more) return "More files";
    const remaining = comparison.total - count;
    if (!remaining) return "";
    return remaining === 1 ? "1 more file" : remaining + " more files";
  }
  for (const file of comparison.files.slice(0, maxProposalFiles)) {
    const name = take(file.path, 300);
    const details = await file.read(patchRoom > 0);
    const counts = details.counts
      ? "+" + details.counts.added + " -" + details.counts.removed
      : "? ?";
    const note = details.omitted ? " (" + details.omitted + ")" : "";
    const line = file.change + " " + name + " " + counts + note + "\n";
    if (Array.from(list + line + more(listed + 1)).length > 6000) break;
    list += line;
    listed++;
    if (details.patch === undefined) {
      cut = true;
      continue;
    }
    const part = take(details.patch, 4000);
    if (part) {
      const addition = take((patch ? "\n" : "") + part, patchRoom);
      patch += addition;
      patchRoom -= Array.from(addition).length;
    }
  }
  const tail = more(listed);
  if (tail) cut = true;
  const header = before + list + tail + "\nPatch\n";
  const text = header + take(patch, 60000 - Array.from(header).length);
  const bounded = fitBytes(text);
  return {
    text: bounded,
    subjects,
    cut: cut || comparison.cut || bounded !== text,
    empty: !comparison.commits.length && !comparison.total && !comparison.more,
  };
}
