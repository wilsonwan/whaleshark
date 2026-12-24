import { errorCode, type ListedRepository } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useSource, type Failure } from "../sessions";
import { useOffersProjectPlaces } from "./new-folder";

export const lookupDelayMs = 400;

export type Lookup =
  | { state: "none" }
  | { state: "looking" }
  | { state: "found"; repository: ListedRepository }
  | { state: "failed"; failure: Failure };

interface Named {
  owner: string;
  name: string;
}

const keyOf = ({ owner, name }: Named) => `${owner}/${name}`.toLowerCase();

/** Whether GitHub does not show it, rather than that it could not be asked. */
export const isMissing = ({ code }: Failure) => code === errorCode.notFound;

/** What GitHub says about the repository typed, asked once the typing pauses. */
export function useRepositoryLookup(
  typed: Named | null,
  known: readonly ListedRepository[],
): Lookup {
  const source = useSource();
  const offers = useOffersProjectPlaces();
  const [answers, setAnswers] = useState<ReadonlyMap<string, Lookup>>(new Map());
  const key = typed && keyOf(typed);
  const own = known.find((one) => keyOf(one) === key);
  const answer = key === null ? undefined : answers.get(key);
  const asks = offers && typed !== null && !own && !answer;
  const { owner = "", name = "" } = typed ?? {};
  useEffect(() => {
    if (!asks) return;
    let current = true;
    const timer = setTimeout(() => {
      void source.readRepository({ owner, name }).then((reply) => {
        if (!current) return;
        const next: Lookup = reply.ok
          ? { state: "found", repository: reply.value }
          : { state: "failed", failure: reply.failure };
        setAnswers((before) => new Map(before).set(keyOf({ owner, name }), next));
      });
    }, lookupDelayMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, asks, owner, name]);
  if (own) return { state: "found", repository: own };
  return answer ?? { state: asks ? "looking" : "none" };
}
