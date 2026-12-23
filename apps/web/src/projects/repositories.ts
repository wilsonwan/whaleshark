import { errorCode, type ListedRepository, type ProjectRepository } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import type { GitHubReading } from "../github";
import { useSource, useSourceState, type Failure } from "../sessions";

const searchDelayMs = 300;

interface Listed {
  repositories: readonly ListedRepository[];
  next: string | null;
}

interface Found {
  query: string;
  repositories: readonly ListedRepository[];
  complete: boolean;
}

export const repositoryLabel = ({ owner, name }: { owner: string; name: string }) =>
  `${owner}/${name}`;

const keyOf = (repository: { owner: string; name: string }) =>
  repositoryLabel(repository).toLowerCase();

function distinct(repositories: readonly ListedRepository[]) {
  return [...new Map(repositories.map((one) => [keyOf(one), one])).values()];
}

function matching(repositories: readonly ListedRepository[], query: string) {
  const words = query.toLowerCase().split(/\s+/);
  return repositories.filter((one) =>
    words.every((word) => `${keyOf(one)} ${one.description.toLowerCase()}`.includes(word)),
  );
}

export function readingOf(failure: Failure): GitHubReading {
  switch (failure.code) {
    case errorCode.forgeSignedOut:
      return { state: "signed-out", message: failure.message };
    case errorCode.forgeUnavailable:
      return { state: "unavailable", message: failure.message };
    default:
      return { state: "failed", message: failure.message };
  }
}

/** The repositories of the signed-in person, or those that match a search, read while `wanted`. */
export function useRepositories(wanted: boolean, query: string) {
  const source = useSource();
  const [reads, setReads] = useState(0);
  const [listed, setListed] = useState<Listed | null>(null);
  const [refusal, setRefusal] = useState<Failure | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!wanted) return;
    let current = true;
    void source.listRepositories(reads > 0 ? { refresh: true } : {}).then((reply) => {
      if (!current) return;
      setRefusal(reply.ok ? null : reply.failure);
      setListed(reply.ok ? reply.value : null);
    });
    return () => {
      current = false;
    };
  }, [source, wanted, reads]);

  const asks = wanted && query !== "" && listed !== null && listed.next !== null;
  const waits = asks && found?.query !== query && problem === null;
  useEffect(() => {
    if (!waits) return;
    let current = true;
    const timer = setTimeout(() => {
      void source.listRepositories({ query }).then((reply) => {
        if (!current) return;
        if (reply.ok) setFound({ query, ...reply.value });
        else setProblem(reply.failure);
      });
    }, searchDelayMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, waits, query]);

  const [asked, setAsked] = useState(query);
  if (asked !== query) {
    setAsked(query);
    setProblem(null);
  }

  async function more() {
    if (!listed?.next || adding) return;
    setAdding(true);
    setProblem(null);
    const reply = await source.listRepositories({ cursor: listed.next });
    setAdding(false);
    if (!reply.ok) return setProblem(reply.failure);
    setListed((before) =>
      before?.next === listed.next
        ? {
            repositories: distinct([...before.repositories, ...reply.value.repositories]),
            next: reply.value.next,
          }
        : before,
    );
  }

  const answered = asks && found?.query === query ? found : null;
  return {
    refusal,
    loading: listed === null && refusal === null,
    repositories:
      answered?.repositories ??
      (query === "" ? (listed?.repositories ?? []) : matching(listed?.repositories ?? [], query)),
    searching: waits,
    complete: answered?.complete ?? true,
    problem,
    adding,
    more: query === "" && listed?.next ? more : null,
    read() {
      setRefusal(null);
      setListed(null);
      setFound(null);
      setProblem(null);
      setReads((count) => count + 1);
    },
  };
}

/** Gives the project a repository on GitHub already is on the source's computer. */
export function useProjectOf(wanted: boolean) {
  const source = useSource();
  const projects = useSourceState()?.projects;
  const [clones, setClones] = useState<readonly ProjectRepository[]>([]);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    void source.projectRepositories().then((reply) => {
      if (current && reply.ok) setClones(reply.value);
    });
    return () => {
      current = false;
    };
  }, [source, wanted, projects?.length]);
  const byName = new Map(
    clones
      .filter(({ project }) => projects?.some(({ id }) => id === project))
      .map((clone) => [keyOf(clone), clone.project]),
  );
  return (repository: { owner: string; name: string } | null) =>
    repository ? byName.get(keyOf(repository)) : undefined;
}
