import { expect, test } from "vite-plus/test";
import { issueLink, linkLimit, reportText, type Report } from "./report";

const facts = {
  app: "1.2.3",
  system: "Linux x86_64",
  connections: ["connection 1: server 1.2.3", "connection 2: Not connected"],
  agents: ["Claude Code 2.1"],
};
const report: Report = { happened: "The list froze\nafter a reload", expected: "", facts };

test("the report names connections by their place and leaves out an empty expectation", () => {
  const text = reportText(report);
  expect(text).toContain("- connection 2: Not connected");
  expect(text).not.toContain("What you expected");
  expect(reportText({ ...report, facts: null })).not.toContain("Details");
});

test("the link opens a new issue with the first line as its title and the report as its body", () => {
  const { url, clipboard } = issueLink(report);
  const parsed = new URL(url);
  expect(parsed.origin + parsed.pathname).toBe(
    "https://github.com/wilsonwan/whaleshark/issues/new",
  );
  expect(parsed.searchParams.get("title")).toBe("The list froze");
  expect(parsed.searchParams.get("body")).toBe(reportText(report));
  expect(clipboard).toBeNull();
});

test("details too long for the link go to the clipboard instead", () => {
  const long = { ...facts, agents: Array.from({ length: 900 }, (_, n) => `Agent ${n} 1.0`) };
  const { url, clipboard } = issueLink({ ...report, facts: long });
  expect(url.length).toBeLessThanOrEqual(linkLimit);
  expect(new URL(url).searchParams.get("body")).not.toContain("Agent 899");
  expect(clipboard).toContain("Agent 899");
});

test("a report too long for any link goes to the clipboard whole", () => {
  const { url, clipboard } = issueLink({ ...report, happened: "x".repeat(9000) });
  expect(url.length).toBeLessThanOrEqual(linkLimit);
  expect(clipboard).toContain("x".repeat(9000));
});
