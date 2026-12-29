import { errorCode } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import {
  failed,
  ready,
  useConnection,
  useSource,
  type MadeProject,
  type Outcome,
  type SessionSource,
} from "../sessions";
import { useOffersFirstCommit } from "./new-folder";

export const freeNameDelayMs = 400;

interface Place {
  /** The folder it goes into, as the person sees it. */
  shown: string;
  /** Undefined for the folder that the computer has for new projects. */
  parent?: string | undefined;
}

interface Answer {
  source: SessionSource;
  typed: string;
  place: string;
  /** Null when the computer gave none. */
  free: string | null;
}

export interface MakesFolder {
  /** The name that the folder gets: the typed one, or the next that is free. */
  name: string | null;
  /** Whether the computer said that the name is free. */
  isKnown: boolean;
  /** Makes the folder with that name. A refusal says what to do in words for the person. */
  make: () => Promise<Outcome<MadeProject>>;
}

/** Makes a folder with the name typed, and finds a free one once the typing pauses. */
export function useMakesFolder(typed: string | null, { shown: place, parent }: Place): MakesFolder {
  const source = useSource();
  const live = ready(useConnection());
  const offers = useOffersFirstCommit();
  const [answer, setAnswer] = useState<Answer>();
  const [isMaking, setIsMaking] = useState(false);
  const isCurrent =
    answer !== undefined &&
    answer.source === source &&
    answer.typed === typed &&
    answer.place === place;
  const free = isCurrent ? answer.free : null;
  const name = free ?? typed;
  const asks = offers && live && typed !== null && !isCurrent && !isMaking;

  useEffect(() => {
    if (!asks) return;
    let current = true;
    const timer = setTimeout(() => {
      void source.freeName({ name: typed, parent }).then((reply) => {
        if (current) setAnswer({ source, typed, place, free: reply.ok ? reply.value : null });
      });
    }, freeNameDelayMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, asks, typed, place, parent]);

  async function make(): Promise<Outcome<MadeProject>> {
    if (typed === null || name === null) return failed("Type a name for the folder.");
    setIsMaking(true);
    const made = await source.createProject({ name, parent });
    if (made.ok) return made;
    const isTaken = made.failure.code === errorCode.alreadyExists;
    const another = isTaken && offers ? await source.freeName({ name: typed, parent }) : undefined;
    setAnswer(another && { source, typed, place, free: another.ok ? another.value : null });
    setIsMaking(false);
    if (!isTaken) return made;
    const next = another?.ok ? `Press again to make ${another.value}.` : "Choose another name.";
    return failed(
      `There is already something named ${name} in ${place}. ${next}`,
      errorCode.alreadyExists,
    );
  }

  return { name, isKnown: free !== null, make };
}
