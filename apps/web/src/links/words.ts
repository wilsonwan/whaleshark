import type { SessionLinks, SessionPullLink } from "@whaleshark/protocol";
import type { Session } from "../sessions";
import { linkColors } from "../ui/github";

export type LinkCounts = NonNullable<Session["links"]>;
export type LinkItem = SessionPullLink | SessionLinks["issues"][number];

export const attentionColor = "text-appr-badge-fg";

const states: Readonly<Record<string, { words: string; color: string }>> = {
  failed: { words: "failed checks or conflicts", color: linkColors.closed },
  attention: { words: "needs attention", color: attentionColor },
  running: { words: "checks running", color: linkColors.draft },
  open: { words: "open", color: linkColors.draft },
  done: { words: "merged or closed", color: linkColors.merged },
};

/** Undefined for a state this app does not know. */
export function linkState(state: string | null) {
  return state !== null && Object.hasOwn(states, state) ? states[state] : undefined;
}

export function counted(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function linksDescription({ pulls, state, ready }: LinkCounts) {
  const words = ready ? "ready to merge" : linkState(state)?.words;
  return counted(pulls, "pull request") + (words ? `, ${words}` : "");
}

export function repositoryName({ owner, name }: LinkItem["repository"]) {
  return `${owner}/${name}`;
}

export function sameRepository(
  a: { forge: string; owner: string; name: string },
  b: { forge: string; owner: string; name: string },
) {
  return (
    a.forge === b.forge &&
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.name.toLowerCase() === b.name.toLowerCase()
  );
}

export function linkKey(
  kind: "pullRequest" | "issue",
  { repository, number }: Pick<LinkItem, "repository" | "number">,
) {
  const { forge, host, owner, name } = repository;
  return [kind, forge, host, owner, name, number].join("/").toLowerCase();
}

export interface Fact {
  text: string;
  tone: "failed" | "attention" | "running" | "passed" | "quiet";
}

export const tones: Record<Fact["tone"], string> = {
  failed: linkColors.closed,
  attention: attentionColor,
  running: "text-working",
  passed: linkColors.open,
  quiet: "text-muted",
};

const watchWords: Readonly<Record<string, string>> = {
  on: "Watching",
  paused: "Watch paused",
  stopped: "Watch stopped",
};

export function pullFacts(pull: SessionPullLink): Fact[] {
  const { state, checks, conflict, review, reviewRequested, ready, watch } = pull;
  const { pending } = checks.counts;
  const failed = checks.counts.failed - (checks.held ?? 0);
  const facts: (Fact | false | undefined | null)[] = [];
  if (state === "merged") facts.push({ text: "Merged", tone: "quiet" });
  else if (state === "closed") facts.push({ text: "Closed", tone: "quiet" });
  else {
    facts.push(
      state === "draft" && { text: "Draft", tone: "quiet" },
      conflict && { text: "Conflicts", tone: "failed" },
      !!checks.held && { text: "Waits for your yes", tone: "attention" },
      failed > 0 && {
        text: failed === 1 ? "1 check failed" : `${failed} checks failed`,
        tone: "failed",
      },
      review === "changes-requested" && { text: "Changes asked for", tone: "attention" },
      reviewRequested && { text: "Waits for your review", tone: "attention" },
      checks.summary === "pending" && {
        text: pending === 1 ? "1 check running" : `${pending} checks running`,
        tone: "running",
      },
      checks.summary === "passed" && { text: "Checks passed", tone: "passed" },
      review === "approved" && { text: "Approved", tone: "passed" },
      ready && !reviewRequested && { text: "Ready to merge", tone: "passed" },
    );
  }
  const watched = watch && Object.hasOwn(watchWords, watch.state) && watchWords[watch.state];
  if (watched) facts.push({ text: watched, tone: "quiet" });
  return facts.filter((fact): fact is Fact => !!fact);
}

/** How a pull request stands, in the few words that matter most. */
export function pullState(pull: SessionPullLink): Fact {
  const { state, checks, conflict, review, reviewRequested, ready } = pull;
  if (state === "merged") return { text: "Merged", tone: "quiet" };
  if (state === "closed") return { text: "Closed", tone: "quiet" };
  if (checks.held && checks.held === checks.counts.failed)
    return { text: "Waits for your yes", tone: "attention" };
  if (checks.summary === "failed") return { text: "Checks failed", tone: "failed" };
  if (conflict) return { text: "Conflicts", tone: "failed" };
  if (review === "changes-requested") return { text: "Changes asked for", tone: "attention" };
  if (reviewRequested) return { text: "Waits for your review", tone: "attention" };
  if (checks.summary === "pending") return { text: "Checks running", tone: "running" };
  if (state === "draft") return { text: "Draft", tone: "quiet" };
  if (ready) return { text: "Ready to merge", tone: "passed" };
  return { text: "Open", tone: "quiet" };
}

/** Reads `#12`, `12` or an address. */
export function linkInput(text: string): { number: number } | { url: string } | null {
  const value = text.trim();
  const number = /^#?(\d+)$/.exec(value);
  if (number) {
    const parsed = Number(number[1]);
    return parsed > 0 && parsed < 2 ** 31 ? { number: parsed } : null;
  }
  return value ? { url: /^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}` } : null;
}
