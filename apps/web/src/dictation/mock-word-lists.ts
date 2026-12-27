import {
  errorCode,
  entityIdSchema,
  wordListEntrySchema,
  sameWordListEntry,
  wordListLimit,
  wordListMethods,
  type WordListTerm,
} from "@whaleshark/protocol";
import { failed, ok, type Outcome } from "../sessions";
import type { DictationSource } from "./source";
import { wordListCache } from "./word-list-cache";

type Project = string | null;
type Actions = Pick<
  DictationSource,
  "addTerm" | "updateTerm" | "removeTerm" | "addHeardAs" | "wordList"
>;

const sample = [
  "Whaleshark",
  "worktree",
  "tailnet",
  "Base UI",
  "transcribe-cpp",
  "Parakeet",
  "build-linux",
  "OpenRouter",
  "Qwen",
  "TypeScript",
  "Vite",
  "Cohere",
];

export function mockWordLists(act: <T>(run: () => Outcome<T>) => Promise<Outcome<T>>): Actions {
  let sequence = 0;
  const lists = new Map<Project, WordListTerm[]>();
  const terms = (project: Project) => lists.get(project) ?? [];
  const validProject = (project: Project) =>
    project === null || entityIdSchema.safeParse(project).success;
  const cache = wordListCache((project) =>
    act(() =>
      validProject(project)
        ? ok({ project, terms: terms(project), limit: wordListLimit })
        : failed("Invalid folder", errorCode.invalidParams),
    ),
  );
  const conflict = () =>
    failed<never>("This word changed. Close it and open it again.", errorCode.conflict);
  const missing = () => failed<never>("The term does not exist", errorCode.notFound);
  const invalid = () => failed<never>("Invalid term or heard spelling", errorCode.invalidParams);

  function find(id: string) {
    for (const [project, entries] of lists) {
      const current = entries.find((entry) => entry.id === id);
      if (current) return { project, current };
    }
  }

  function save(
    project: Project,
    spelling: string,
    aliases: string[],
    current?: WordListTerm,
  ): Outcome<WordListTerm> {
    const parsed = wordListEntrySchema.safeParse({ term: spelling, heardAs: aliases });
    if (!parsed.success) return invalid();
    const { term, heardAs } = parsed.data;
    if (current && sameWordListEntry(current, parsed.data)) return ok(current);
    const keys = new Set([term, ...heardAs].map((value) => value.toLowerCase()));
    const rest = terms(project).filter((entry) => entry !== current);
    for (const entry of rest) {
      if (entry.term.toLowerCase() === term.toLowerCase())
        return failed("The list already holds this term", errorCode.termExists);
      if ([entry.term, ...entry.heardAs].some((value) => keys.has(value.toLowerCase())))
        return failed("Another term uses this spelling", errorCode.heardAsTaken);
    }
    if (rest.length >= wordListLimit)
      return failed("The list already holds 500 terms", errorCode.wordListFull);
    const updated = ++sequence;
    const entry = { id: current?.id ?? "sample-term-" + updated, term, heardAs, updated };
    lists.set(project, [entry, ...rest]);
    cache.changed(project);
    return ok(entry);
  }

  for (const name of sample) save(null, name, name === "Whaleshark" ? ["whale shark"] : []);
  return {
    wordList: cache.wordList,
    addTerm: ({ project, term, heardAs }) =>
      act(() =>
        validProject(project)
          ? save(project, term, heardAs)
          : failed("Invalid folder", errorCode.invalidParams),
      ),
    updateTerm: ({ id, term, heardAs, original }) =>
      act(() => {
        const found = find(id);
        if (!found) return missing();
        if (original && !sameWordListEntry(found.current, original)) return conflict();
        if (term === undefined && heardAs === undefined) return invalid();
        return save(
          found.project,
          term ?? found.current.term,
          heardAs ?? found.current.heardAs,
          found.current,
        );
      }),
    removeTerm: ({ id, original }) =>
      act(() => {
        const found = find(id);
        if (!found) return missing();
        if (original && !sameWordListEntry(found.current, original)) return conflict();
        lists.set(
          found.project,
          terms(found.project).filter((entry) => entry !== found.current),
        );
        cache.changed(found.project);
        return ok({});
      }),
    addHeardAs: (params) =>
      act(() => {
        const parsed = wordListMethods["dictation.addHeardAs"].params.safeParse(params);
        if (!parsed.success) return invalid();
        const { project, term, heardAs } = parsed.data;
        const current = terms(project).find(
          (entry) => entry.term.toLowerCase() === term.toLowerCase(),
        );
        if (current?.heardAs.some((value) => value.toLowerCase() === heardAs.toLowerCase()))
          return ok(current);
        return save(
          project,
          current?.term ?? term,
          [...(current?.heardAs ?? []), heardAs],
          current,
        );
      }),
  };
}
