import { appendFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const titleAnswers = [
  "normal",
  "plain",
  "retry",
  "long",
  "empty",
  "failure",
  "hang",
  "held",
  "swap",
  "number",
  "negation",
  "added",
  "reply",
] as const;
export type TitleAnswer = (typeof titleAnswers)[number];

export async function testTitle(
  answer: string,
  text: string,
  options: Record<string, unknown>,
  operation: "--title" | "--pull-request" | "--clean-up" = "--title",
): Promise<string> {
  const folder = process.cwd();
  const report = {
    pid: process.pid,
    folder,
    files: readdirSync(folder),
    mode: statSync(folder).mode & 0o777,
    ...options,
  };
  appendFileSync(join(homedir(), "title-calls"), JSON.stringify(report) + "\n");
  if (answer === "held") {
    while (!existsSync(join(homedir(), "release-title"))) await delay(20);
  }
  if (operation === "--clean-up") {
    switch (answer) {
      case "swap":
      case "held":
      case "retry":
        return text.replace("vight", "Vite");
      case "number":
        return text.replace("two", "three");
      case "negation":
        return text.replace("not ", "");
      case "added":
        return text + " please";
      case "reply":
        return "Sure, here's the corrected text: " + text;
      case "long":
        return "x".repeat(20_000);
      case "failure":
        process.stderr.write("private-failure-marker\n");
        break;
      case "empty":
      case "hang":
        break;
      default:
        return text;
    }
  }
  if (operation === "--pull-request") {
    const title = "Title: Update " + text.split("\nBranch\n")[1]?.split("\n")[0] + ".";
    const description = "Review @alice and @org/team.";
    if (answer === "retry") process.stderr.write("private-stderr-marker\n");
    if (answer === "plain") return title + "\n" + description;
    if (answer === "normal" || answer === "held" || answer === "retry")
      return JSON.stringify({ title, description });
    if (answer === "long")
      return "Title: Fix\u0001 the build.\nAsk @bob and `@alice`\n```\n@code\n```\n".padEnd(
        50_000,
        "x",
      );
    if (answer === "failure") process.stderr.write("private-failure-marker\n");
  }
  switch (answer) {
    case "long":
      return '\n"**Title: Fix\u0001 the build.**"\n'.padEnd(20_000, "x");
    case "empty":
      return "";
    case "failure":
      process.exit(1);
    case "hang":
      setInterval(() => {}, 60_000);
      return new Promise<never>(() => {});
    default:
      return "Task " + text.trim().split(/\s+/u).slice(0, 7).join(" ");
  }
}
