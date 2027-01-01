import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { boundedText, errorCode, safeCount } from "./messages.ts";
import { clientPathSchema, localPathSchema, realPathSchema } from "./paths.ts";
import { controlCharacter, folderNameSchema } from "./projects.ts";

export const cloneDetailsFeature = "clone-details";
export const maxRunningClones = 2;
export const maxEndedClones = 8;

const ipv6 = z.ipv6();

/** Checks the original spelling before Git can interpret options, escapes or transports. */
export function cloneAddress(url: string): { host: string; path: string } | { error: string } {
  if (!url || url.length > 4096 || Array.from(url).length > 2048)
    return { error: "Enter a URL of 1 to 2,048 characters." };
  if (url.startsWith("-")) return { error: "A repository URL cannot start with a dash." };
  if (/[\p{Cs}\p{Cc}\s\\]/u.test(url))
    return { error: "A repository URL cannot contain spaces, control characters or backslashes." };
  if (/^(http|git):\/\//i.test(url))
    return { error: "Use HTTPS or SSH. HTTP and Git do not protect the connection." };
  const local = { error: "Enter an HTTPS or SSH URL instead of a local path." };
  if (/^file:\/\//i.test(url)) return local;
  const scheme = /^([a-zA-Z][\w+.-]*):\/\//.exec(url);
  let authority: string;
  let path: string;
  if (scheme) {
    if (scheme[1] !== "https" && scheme[1] !== "ssh")
      return { error: "Only HTTPS and SSH repository URLs are allowed." };
    const start = scheme[0].length;
    const slash = url.indexOf("/", start);
    authority = url.slice(start, slash < 0 ? undefined : slash);
    if (scheme[1] === "https" && authority.includes("@"))
      return { error: "Put credentials in a credential helper, not in the URL." };
    path = slash < 0 ? "" : url.slice(slash + 1);
  } else {
    const short = /^((?:[^@/:]+@)?(?:\[[^\]]+\]|[^/:]+)):(.*)$/u.exec(url);
    if (!short) return local;
    authority = short[1]!;
    path = short[2]!;
    if (path.startsWith(":"))
      return { error: "Git remote helpers cannot be used to clone a repository." };
    if (/^[A-Za-z]$/.test(authority.split("@").at(-1)!)) return local;
  }
  if (!path) return { error: "Give the repository path after the host." };
  const at = authority.indexOf("@");
  if (at >= 0 && !/^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$/.test(authority.slice(0, at)))
    return {
      error:
        "Use an SSH user of 1 to 64 letters, digits, dots, underscores or dashes, without a leading dash.",
    };
  const address = authority.slice(at + 1);
  const colon = address.indexOf(":", address.lastIndexOf("]") + 1);
  const host = colon < 0 ? address : address.slice(0, colon);
  if (
    !/^[A-Za-z0-9.][A-Za-z0-9.-]{0,252}$/.test(host) &&
    !(host.startsWith("[") && host.endsWith("]") && ipv6.safeParse(host.slice(1, -1)).success)
  )
    return {
      error:
        "Use a host of 1 to 253 letters, digits, dots or dashes without a leading dash, or an IPv6 address in brackets.",
    };
  if (colon >= 0) {
    const port = address.slice(colon + 1);
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
      return { error: "Use a decimal port from 1 to 65,535." };
  }
  return { host, path };
}

export const cloneFailureSchema = z.enum([
  errorCode.failed,
  errorCode.notFound,
  errorCode.notAFolder,
  errorCode.permissionDenied,
  errorCode.notAllowed,
  errorCode.alreadyExists,
  errorCode.alreadyAdded,
  errorCode.tooManyProjects,
  errorCode.gitBusy,
  errorCode.gitUnavailable,
  errorCode.timedOut,
  errorCode.noSpace,
  errorCode.authenticationFailed,
  errorCode.networkFailed,
  errorCode.gitFailed,
]);
const common = z.object({
  id: z.uuid(),
  url: z.string().refine((url) => "host" in cloneAddress(url)),
  parent: localPathSchema(realPathSchema).refine((path) => !controlCharacter.test(path)),
  name: folderNameSchema,
  phase: z.enum([
    "connecting",
    "counting",
    "compressing",
    "receiving",
    "resolving",
    "checking-out",
  ]),
  percent: safeCount().max(100).nullable(),
  received: safeCount().nullable(),
  bytesPerSecond: safeCount().nullish(),
  gitDetails: boundedText(16384).nullish(),
  startedAt: safeCount(),
  endedAt: safeCount(),
  project: z.null(),
  code: z.null(),
  message: z.null(),
});
const clone = z.discriminatedUnion("state", [
  common.extend({ state: z.literal("running"), endedAt: z.null() }),
  common.extend({ state: z.literal("done"), project: entityIdSchema }),
  common.extend({ state: z.literal("cancelled") }),
  common.extend({
    state: z.literal("failed"),
    code: cloneFailureSchema,
    message: boundedText(500),
  }),
]);
export type Clone = z.output<typeof clone>;
const snapshot = z.object({
  clones: z
    .array(clone)
    .max(maxRunningClones + maxEndedClones)
    .refine((list) => {
      const running = list.filter((item) => item.state === "running").length;
      return running <= maxRunningClones && list.length - running <= maxEndedClones;
    }),
});
const id = z.object({ clone: z.uuid() });
const empty = z.object({});
export const cloneMethods = {
  /**
    Without `parent` the folder goes into the folder for new projects, which is made when it is missing.
    Without `name` it gets the repository's name, or the first of `name-2`, `name-3` and so on that
    is free. Only for servers with the feature `github-repositories`; others need both.
  */
  "projects.clone": {
    params: z.object({
      url: z.string(),
      parent: clientPathSchema.optional(),
      name: folderNameSchema.optional(),
    }),
    result: id,
  },
  "clones.subscribe": { params: empty, result: snapshot },
  "clones.cancel": { params: id, result: empty },
};
export const cloneEvents = { "clones.changed": { data: snapshot } };
