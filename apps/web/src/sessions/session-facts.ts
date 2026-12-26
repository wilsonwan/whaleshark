import { useCallback, useRef, useState } from "react";
import { isWithoutFolder, type SessionSource } from "./data";
import { linkedItems, type LinkedItem } from "./linked-items";
import type { Session } from "./model";

/** What a session's card shows beyond what every session carries, looked up when it is first shown. */
export interface SessionFacts {
  /** The branch its project's folder is on. */
  branch?: string;
  /** The name of its model. */
  model?: string;
  links?: readonly LinkedItem[];
}

type Models = ReturnType<SessionSource["listModels"]>;

async function lookUp(
  source: SessionSource,
  session: Session,
  modelsOf: (source: SessionSource, agent: string, model: string) => Models,
): Promise<SessionFacts> {
  const { id, project, agent, model, worktree, links } = session;
  const [bases, models, linked] = await Promise.all([
    worktree || isWithoutFolder(source.getState(), project) ? undefined : source.listBases(project),
    model === null ? undefined : modelsOf(source, agent, model),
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
  const modelsOf = useCallback(async (source: SessionSource, agent: string, model: string) => {
    let held = lists.current.get(source);
    if (!held) lists.current.set(source, (held = new Map<string, Models>()));
    const known = held.get(agent);
    if (known) {
      const outcome = await known;
      if (outcome.ok && outcome.value.some((entry) => entry.id === model)) return outcome;
    }
    const newer = held.get(agent);
    if (newer && newer !== known) return newer;
    const asked = source.listModels(agent).then((outcome) => {
      if (!outcome.ok && held.get(agent) === asked) held.delete(agent);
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
