import {
  errorCode,
  maxTitleLength,
  permissionModes,
  type GitRepository,
  type PermissionMode,
} from "@whaleshark/protocol";
import type { z } from "zod";
import { cutString } from "../item-size.ts";
import type { StoredProject } from "../projects.ts";
import { ActionError } from "../sessions.ts";
import { checkValues, type Conversation, type StartInput } from "../tools/session-tools.ts";
import type { startSchema } from "./visitors.ts";

type Ask = z.input<typeof startSchema>;

export interface AwayStart {
  ask: Ask;
  /** What the other computer does not have of the work here, for the agent. */
  missing: string | undefined;
}

const some = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Where a session on another computer begins: at a pushed branch, or in the folder of the project. */
export function pushedBase(
  repository: GitRepository | null,
  input: Pick<StartInput, "worktree" | "baseBranch">,
  /** The remote that both computers have. */
  remote: string | undefined,
): { base: string | undefined; missing: string | undefined } {
  if (input.worktree === false || !repository)
    return {
      base: undefined,
      missing: "It works in the folder of the project there, with the files that are in it now.",
    };
  if (input.baseBranch !== undefined) return { base: input.baseBranch, missing: undefined };
  const { branch, upstream, counts } = repository;
  const what =
    branch === null ? "What is checked out here" : `The branch ${cutString(branch, 200)}`;
  if (!upstream || upstream.gone)
    throw new ActionError(
      errorCode.notAllowed,
      `${what} is not pushed, so the other computer cannot get it. Push it first, or give a pushed branch as baseBranch.`,
    );
  if (remote === undefined)
    throw new ActionError(
      errorCode.notAllowed,
      "Nobody can tell which remote both computers have: none here is called origin, and there is not exactly one. Give a branch that the other computer can get as baseBranch.",
    );
  if (!upstream.name.startsWith(`${remote}/`))
    throw new ActionError(
      errorCode.notAllowed,
      `${what} is not pushed to ${cutString(remote, 200)}, the remote that the other computer gets it from, but to ${cutString(upstream.name, 200)}. Push it there, or give a branch of ${cutString(remote, 200)} as baseBranch.`,
    );
  const files = counts.conflicted + counts.staged + counts.unstaged + counts.untracked;
  const left = [
    ...(upstream.ahead ? [some(upstream.ahead, "commit", "commits") + " not pushed"] : []),
    ...(files ? [some(files, "change", "changes") + " not committed"] : []),
  ];
  return {
    base: upstream.name.slice(remote.length + 1),
    missing: left.length
      ? `The other computer does not have your latest work: ${left.join(" and ")}. The session there begins at what was pushed.`
      : undefined,
  };
}

/** What another computer is asked to start, checked as a start on this one. */
export function awayStart(
  server: Conversation,
  caller: string,
  input: StartInput,
  {
    project,
    repository,
    remote,
  }: { project: StoredProject; repository: GitRepository | null; remote: string | undefined },
): AwayStart {
  const { data, mode: ceiling } = server.session(caller);
  const { agent = data.agent, mode, model, thinkingLevel, branch, baseBranch } = input;
  if (input.attachments)
    throw new ActionError(
      "invalid_input",
      "Files cannot be attached for another computer yet. Push them, or put them in the text",
    );
  checkValues(server, caller, [agent, mode, model, thinkingLevel, branch, baseBranch]);
  refuseHigher(mode, ceiling);
  const key = project.shared?.key;
  if (key === undefined)
    throw new ActionError(
      errorCode.notAllowed,
      "Nobody can tell which project of the other computer is the same as this one: it has no address, or is a second copy here",
    );
  const { base, missing } = pushedBase(repository, input, remote);
  if (base === undefined && branch !== undefined)
    throw new ActionError("invalid_input", "A branch needs a new worktree");
  return {
    ask: {
      key,
      base,
      text: server.forwarded(caller, input.text),
      agent,
      mode,
      model,
      thinkingLevel,
      branch,
      ...(input.title !== undefined && {
        title: cutString(server.scrub(caller, input.title), maxTitleLength),
      }),
    },
    missing,
  };
}

function refuseHigher(mode: PermissionMode | undefined, ceiling: PermissionMode) {
  if (mode && permissionModes.indexOf(mode) > permissionModes.indexOf(ceiling))
    throw new ActionError(
      errorCode.notAllowed,
      `A session you start cannot have a higher permission mode than yours (${ceiling})`,
    );
}
