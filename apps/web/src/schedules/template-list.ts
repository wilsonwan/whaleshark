import { weekdays } from "@whaleshark/protocol";
import type { Time } from "./form";

type Day = (typeof weekdays)[number];

export type TemplateTime =
  | { kind: "daily"; days: readonly Day[]; at: string }
  | { kind: "every"; minutes: number }
  | { kind: "tomorrow"; hour: number };

export interface Template {
  id: string;
  name: string;
  line: string;
  when: TemplateTime;
  target: "new" | "self";
  worktree: boolean;
  prompt: string;
  script?: string;
}

const workdays: Day[] = ["mon", "tue", "wed", "thu", "fri"];

/** The time a template runs, in `zone`, for an automation made at `now`. */
export function templateTime(when: TemplateTime, now: number, zone: string): Time {
  if (when.kind === "every") return when;
  if (when.kind === "daily") return { kind: "daily", days: [...when.days], times: [when.at], zone };
  const date = new Date(now);
  date.setDate(date.getDate() + 1);
  date.setHours(when.hour, 0, 0, 0);
  return { kind: "once", at: date.getTime() };
}

const failedRunScript = `base=$(git rev-parse --abbrev-ref origin/HEAD 2>/dev/null | sed 's#^origin/##')
run=$(gh run list --branch "\${base:-main}" --limit 1 --json conclusion,displayTitle,url \\
  --jq '.[] | select(.conclusion == "failure") | "\\(.displayTitle) \\(.url)"')
[ -n "$run" ] || exit 1
echo "$run"
`;

export const templates: readonly Template[] = [
  {
    id: "morning-briefing",
    name: "Morning briefing",
    line: "What changed overnight and what needs you today",
    when: { kind: "daily", days: workdays, at: "08:30" },
    target: "new",
    worktree: false,
    prompt:
      "Give me a short briefing on this repository. Cover: commits on the default branch since the previous working day, pull requests opened, merged or waiting for my review, and CI runs that failed. Finish with the three things I should look at first today, each with a link. Do not change any files.",
  },
  {
    id: "failed-ci",
    name: "Failed CI on the main branch",
    line: "Looks into a failed run and proposes a fix",
    when: { kind: "every", minutes: 60 },
    target: "new",
    worktree: true,
    prompt:
      "The latest CI run on the default branch failed; its details are below. Read the failing job's log, find the cause, and say whether it is a real failure or an unsteady test. If it is real and the fix is small, make it on a new branch in this worktree and run the relevant tests. Do not push. End with what you found and what you changed.",
    script: failedRunScript,
  },
  {
    id: "review-comments",
    name: "Review comments waiting",
    line: "Collects unanswered review comments on your pull requests",
    when: { kind: "daily", days: workdays, at: "15:00" },
    target: "new",
    worktree: false,
    prompt:
      "Find my open pull requests in this repository and every review comment on them that has no reply from me. For each one, quote the comment in a line, say what it asks for, and suggest a reply or the change it needs. Do not reply, resolve or push anything.",
  },
  {
    id: "new-issues",
    name: "New issues overview",
    line: "Sorts issues opened since the last working day",
    when: { kind: "daily", days: workdays, at: "09:30" },
    target: "new",
    worktree: false,
    prompt:
      "List the issues opened in this repository since the previous working day. For each: one line on what it is about, a suggested label, whether it looks like a duplicate of an existing issue (with its number), and what information is missing. Do not comment, label or close anything.",
  },
  {
    id: "dependency-updates",
    name: "Dependency updates",
    line: "Tries safe updates on a branch and runs the tests",
    when: { kind: "daily", days: ["mon"], at: "10:00" },
    target: "new",
    worktree: true,
    prompt:
      "Check this repository's dependencies for newer versions. On a new branch in this worktree, apply the patch and minor updates, then install and run the tests. Leave major updates out and list them with what would need to change. Report which updates passed and which broke tests. Do not push.",
  },
  {
    id: "flaky-tests",
    name: "Flaky test hunt",
    line: "Runs the tests several times and lists the unsteady ones",
    when: { kind: "daily", days: weekdays, at: "02:00" },
    target: "new",
    worktree: true,
    prompt:
      "Run the test suite three times in a row. List every test that passed in one run and failed in another, with its error each time it failed. If none differ, say so in one line. Do not change any files.",
  },
  {
    id: "code-notes",
    name: "Notes left in the code",
    line: "Lists TODO and FIXME notes added this week",
    when: { kind: "daily", days: ["fri"], at: "14:00" },
    target: "new",
    worktree: false,
    prompt:
      "Find TODO, FIXME and HACK notes added to this repository in the last seven days, using the Git history. For each: the file and line, who added it, and one line on whether it should become an issue, be fixed now, or be removed. Do not change any files.",
  },
  {
    id: "stale-docs",
    name: "Docs that went stale",
    line: "Finds docs that no longer match the code",
    when: { kind: "daily", days: ["wed"], at: "11:00" },
    target: "new",
    worktree: true,
    prompt:
      "Compare the README and the docs folder with the code as it is now. List statements that are no longer true: commands, options, file names, behaviour. On a new branch in this worktree, correct the ones that are clearly wrong and leave the rest as questions. Do not push.",
  },
  {
    id: "release-notes",
    name: "Release notes draft",
    line: "Drafts notes from what was merged since the last tag",
    when: { kind: "daily", days: ["fri"], at: "16:00" },
    target: "new",
    worktree: false,
    prompt:
      "Write release notes for everything merged to the default branch since the latest tag. Group them as New, Changed and Fixed, one line each in plain words for users, with the pull request number. Put internal changes in a short separate list. Do not create a tag or a release.",
  },
  {
    id: "pick-up-tomorrow",
    name: "Pick this up tomorrow",
    line: "Brings this session back tomorrow morning",
    when: { kind: "tomorrow", hour: 9 },
    target: "self",
    worktree: false,
    prompt:
      "Re-read our conversation and the current state of the files. Tell me in a few lines where we stopped, what is done, and what the next step is, then wait for me before doing it.",
  },
];
