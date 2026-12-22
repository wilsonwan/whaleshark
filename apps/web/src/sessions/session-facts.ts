import type { SessionLinks } from "@whaleshark/protocol";
import { useCallback, useRef, useState } from "react";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { linkedPullColor, pullRequestIcons } from "./pull-request-look";

export interface LinkedItem {
  kind: "issue" | keyof typeof pullRequestIcons;
  number: number;
  title: string;
  color: string;
  state: string;
}

/** What a session's card shows beyond what every session carries, looked up when it is first shown. */
export interface SessionFacts {
  /** The branch its project's folder is on. */
  branch?: string;
  /** The name of its model. */
  model?: string;
  links?: readonly LinkedItem[];
}

function linkedItems({ pulls, issues }: SessionLinks): LinkedItem[] {
  return [
    ...pulls.map((pull) => ({
      kind: pull.state,
      number: pull.number,
      title: pull.title,
      color: linkedPullColor(pull),
      state: pull.state,
    })),
    ...issues.map(({ number, title, state }) => ({
      kind: "issue" as const,
      number,
      title,
      color: "text-muted",
      state,
    })),
  ];
}

type Models = ReturnType<SessionSource["listModels"]>;

async function lookUp(
  source: SessionSource,
  session: Session,
  modelsOf: (source: SessionSource, agent: string) => Models,
): Promise<SessionFacts> {
  const { id, project, agent, model, worktree, links } = session;
  const [bases, models, linked] = await Promise.all([
    worktree ? undefined : source.listBases(project),
    model === null ? undefined : modelsOf(source, agent),
    links && links.pulls + links.issues > 0
      ? source.links("links.list", { session: id })
      : undefined,
  ]);
  const head = bases?.ok ? bases.value.current : null;
  const branch = head?.branch ?? head?.commit?.slice(0, 8);
  const name = models?.ok ? models.value.find((entry) => entry.id === model)?.name : undefined;
  return {
    ...(branch && { branch }),
    ...(name && { model: name }),
    ...(linked?.ok && { links: linkedItems(linked.value) }),
  };
}

/** The facts looked up so far, by session. What was found stays until it is looked up again. */
export function useSessionFacts() {
  const [facts, setFacts] = useState<ReadonlyMap<string, SessionFacts>>(new Map());
  const pending = useRef(new Set<string>());
  const lists = useRef(new WeakMap<SessionSource, Map<string, Models>>());
  const modelsOf = useCallback((source: SessionSource, agent: string) => {
    let held = lists.current.get(source);
    if (!held) lists.current.set(source, (held = new Map<string, Models>()));
    const known = held.get(agent);
    if (known) return known;
    const asked = source.listModels(agent).then((outcome) => {
      if (!outcome.ok) held.delete(agent);
      return outcome;
    });
    held.set(agent, asked);
    return asked;
  }, []);
  const look = useCallback(
    (source: SessionSource, session: Session) => {
      if (pending.current.has(session.id)) return;
      pending.current.add(session.id);
      void lookUp(source, session, modelsOf)
        .then((found) =>
          setFacts((before) =>
            JSON.stringify(before.get(session.id)) === JSON.stringify(found)
              ? before
              : new Map(before).set(session.id, found),
          ),
        )
        .finally(() => pending.current.delete(session.id));
    },
    [modelsOf],
  );
  return { facts, look };
}
