import { errorCode, type GitRepository, type PermissionMode } from "@whaleshark/protocol";
import { missingGitMessage, type RunGit } from "../git-run.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import { project, setup } from "../tools/test-session-tools.ts";
import { AwayWork } from "./away-work.ts";
import type { LinkedWork } from "./index.ts";
import type { Described } from "./describe.ts";
import type { PeerAnswer } from "./peer-line.ts";
import { Visitors } from "./visitors.ts";
import type { Claim, News } from "./wire.ts";

export const [lampId, deskId, atticId] = ["1", "2", "3"].map(
  (digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`,
) as [string, string, string];

export const onWire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const later = (clock: () => SessionClock): SessionClock => ({
  now: () => clock().now(),
  setTimeout: (run, ms) => clock().setTimeout(run, ms),
  clearTimeout: (timer) => clock().clearTimeout(timer),
});

/** What Git's runner says of the projects here, whose folders do not exist, without a process. */
const runGit: RunGit = () =>
  Promise.reject(new MethodError(errorCode.gitUnavailable, missingGitMessage));

type Options = Parameters<typeof setup>[0];

/** The lamp, whose agents may use the desk. Everything they say goes over the wire as text. */
export function twoComputers({
  lamp: lampOptions,
  desk: deskOptions,
}: { lamp?: Options; desk?: Options } = {}) {
  let away!: AwayWork;
  let visitors!: Visitors;
  const link = {
    isOpen: true,
    isLinked: true,
    /** Whether the desk knows the word about modes. */
    hearsModes: true,
    most: undefined as PermissionMode | undefined,
    claim: undefined as ((claim: Claim) => unknown) | undefined,
    repository: null as GitRepository | null,
    guests: new Set<string>(),
    lost: [] as News[],
    asked: [] as { tool: string; claim: unknown; input: unknown }[],
    answer: undefined as ((text: string) => string | Promise<string>) | undefined,
    isAnswerLost: false,
    /** Whether the desk is of a version that does not tell of the turns of a starter. */
    hidesTurns: false,
    /** Whether the desk is of a version that does not tell of pull requests. */
    hidesPulls: false,
    deliverEarly: false,
    /** Whether the desk is too old to take work. */
    isOld: false,
    shares: true,
    lampIs: {} as Partial<Described>,
    deskIs: {} as Partial<Described>,
  };
  const told = ({ starterTurn, pull, ...news }: News) =>
    onWire<News>({
      ...news,
      ...(!link.hidesTurns && { starterTurn }),
      ...(!link.hidesPulls && { pull }),
    });
  const described = async (work: LinkedWork, is: Partial<Described>): Promise<Described> => ({
    ...(await work.describe()),
    projects: [{ key: "example.com/api", name: "API" }],
    cpuPercent: 0,
    memoryFreePercent: 100,
    waitPercent: 0,
    turn: "normal",
    atOnce: 4,
    ...is,
  });
  const shared = <T extends { id: string }>(row: T | undefined) =>
    row && { ...row, ...(row.id === project && { shared: { key: "example.com/api" } }) };

  const desk = setup({
    runGit,
    ...deskOptions,
    linkedWork: (work: LinkedWork) => {
      visitors = new Visitors({
        ...work,
        describe: () => described(work, link.deskIs),
        sessions: work.toolSessions,
        clock: later(() => desk.clock),
        log: () => {},
        most: () => link.most,
        isLinked: (computer) => link.isLinked && computer === lampId,
        projectWith: async (key) =>
          key === "example.com/api" ? work.projects().find(({ id }) => id === project) : undefined,
        send: (_computer, news) => {
          if (link.isOpen && (!link.isAnswerLost || link.deliverEarly))
            away.said(deskId, { is: "news", news: told(news) });
          else link.lost.push(news);
        },
      });
      work.observe((previous, current) => visitors.changed(previous, current));
      return {
        computers: {
          take: () => undefined,
          list: async () => ({ text: "{}" }),
          childrenOf: () => [],
        },
        awaySessions: {
          caller: (id) => visitors.caller(id),
          running: () => 0,
          modeChanged: () => {},
        },
      };
    },
  });

  async function ask(
    question: { tool: string; claim: unknown; input: unknown },
    signal?: AbortSignal,
  ): Promise<PeerAnswer> {
    if (!link.isOpen || link.isOld) return { lost: "away" };
    const claim = link.claim ? link.claim(question.claim as Claim) : question.claim;
    const asked = onWire({ ...question, claim });
    link.asked.push(asked);
    const running = visitors.run(lampId, asked, signal ?? new AbortController().signal);
    if (signal?.aborted) return { lost: "late" };
    const outcome = await running;
    if (link.isAnswerLost) return { lost: "broke" };
    if ("error" in outcome) return { error: outcome.error };
    return { text: (await link.answer?.(outcome.text)) ?? outcome.text };
  }

  const lamp = setup({
    runGit,
    ...lampOptions,
    linkedWork: (work: LinkedWork) => {
      away = new AwayWork({
        ...work,
        describe: () => described(work, link.lampIs),
        here: () => ({ computer: lampId, name: "Lamp" }),
        shares: () => link.shares,
        clock: later(() => lamp.clock),
        log: () => {},
        linked: () =>
          link.isLinked
            ? [
                {
                  computer: deskId,
                  name: "Desk",
                  message: link.isOpen ? undefined : "Desk is away. It tries again by itself.",
                  line: {
                    state: link.isOpen ? "open" : "unreachable",
                    isOld: link.isOld,
                    ask: (question, _ms, signal) => ask(question, signal),
                    tellModes: (claims) => {
                      if (link.hearsModes) visitors.modes(lampId, onWire(claims));
                      return link.hearsModes;
                    },
                  },
                },
              ]
            : [],
        project: async (id) => shared(await work.project(id)),
        projects: () => work.projects().map((one) => shared(one)!),
        repository: async () => link.repository,
        hearsGuests: (session) => link.guests.has(session),
      });
      return {
        computers: away,
        awaySessions: {
          caller: (id) => away.caller(id),
          running: (id) => away.running(id),
          modeChanged: (id) => away.modeChanged(id),
        },
      };
    },
  });

  /** As when a line breaks, and as when the computer is back and tells where everything stands. */
  function breaks(hasMoved = false) {
    link.isOpen = false;
    away.lineChanged(deskId, false, hasMoved);
  }
  function comesBack(old = false) {
    link.isOpen = true;
    away.lineChanged(deskId, true);
    const news = visitors.all(lampId);
    for (const one of old ? news.slice(0, 200) : news)
      away.said(deskId, { is: "news", news: told(one) });
    if (!old || news.length <= 200) away.said(deskId, { is: "told", count: news.length });
  }
  return { lamp, desk, link, breaks, comesBack, away, visitors, ask };
}
