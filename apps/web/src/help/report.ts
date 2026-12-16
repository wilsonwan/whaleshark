export const repository = "https://github.com/wilsonwan/whaleshark";

export interface ReportFacts {
  app: string;
  system: string;
  /** One line per connection, in order, named by its place in the list. */
  connections: readonly string[];
  agents: readonly string[];
}

export interface Report {
  happened: string;
  expected: string;
  facts: ReportFacts | null;
}

/** The longest new-issue link opened. Longer details go to the clipboard instead. */
export const linkLimit = 8000;

export function detailsText({ app, system, connections, agents }: ReportFacts) {
  return [
    `App: ${app}`,
    `System: ${system}`,
    `Connections: ${connections.length}`,
    ...connections.map((line) => `- ${line}`),
    `Agents: ${agents.length ? "" : "none listed"}`.trimEnd(),
    ...agents.map((line) => `- ${line}`),
  ].join("\n");
}

function body(report: Report, details: string) {
  return [
    "### What happened",
    report.happened.trim(),
    ...(report.expected.trim() ? ["", "### What you expected", report.expected.trim()] : []),
    ...(details ? ["", "### Details", "```", details, "```"] : []),
  ].join("\n");
}

export function reportText(report: Report) {
  return body(report, report.facts ? detailsText(report.facts) : "");
}

function title(report: Report) {
  const line = report.happened.trim().split("\n")[0] ?? "";
  return Array.from(line).length > 80 ? Array.from(line).slice(0, 79).join("") + "…" : line;
}

function link(report: Report, text: string) {
  const query = new URLSearchParams({ title: title(report), body: text });
  return `${repository}/issues/new?${query}`;
}

/**
 * The new-issue link for a report, and what goes to the clipboard because the link cannot carry
 * it: the details, or the whole report, when it would make the link longer than `linkLimit`.
 */
export function issueLink(report: Report): { url: string; clipboard: string | null } {
  const whole = link(report, reportText(report));
  if (whole.length <= linkLimit) return { url: whole, clipboard: null };
  if (report.facts) {
    const short = link(report, body(report, "The details are on the clipboard. Paste them here."));
    if (short.length <= linkLimit) return { url: short, clipboard: detailsText(report.facts) };
  }
  return {
    url: link(report, "The report is on the clipboard. Paste it here."),
    clipboard: reportText(report),
  };
}
