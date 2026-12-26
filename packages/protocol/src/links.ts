import { z } from "zod";
import { entityIdSchema, linkWordSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { pullRequestSchema, pullRequestWatchSchema } from "./pull-requests.ts";

/** The most pull requests a session holds, and the most issues. */
export const maxSessionLinks = 50;
/** The longest address `links.add` takes, in characters. */
export const maxLinkAddressLength = 2000;

const number = z
  .int()
  .positive()
  .max(2 ** 31 - 1);
const repository = z.object({
  forge: boundedText(32),
  host: boundedText(253),
  owner: boundedText(39),
  name: boundedText(100),
});
export type LinkRepository = z.output<typeof repository>;

const kind = z.enum(["pullRequest", "issue"]);
const { url, title, state, head, base, linkedBy, checkedAt } = pullRequestSchema.shape;
const checks = pullRequestSchema.shape.checks.pick({ summary: true, counts: true, held: true });

const linked = { repository, number, url, title, linkedBy, linkedAt: safeCount(), checkedAt };

const pull = z.object({
  ...linked,
  state,
  head,
  base,
  /** What the pull request asks for, in the words of the session's `links.state`. */
  urgency: linkWordSchema,
  checks,
  /** Null until the forge says. */
  conflict: z.boolean().nullable(),
  /** `approved`, `changes-requested`, `required`, or null when no review is asked for. */
  review: linkWordSchema.nullable(),
  /** Whether it waits for a review by the person signed in to the forge. */
  reviewRequested: z.boolean(),
  /** `isReadyToMerge` of it, whatever else waits. */
  ready: z.boolean(),
  /** `position` counts from 1, the layer closest to the base, to `size`. */
  stack: z
    .object({
      id: boundedText(500),
      position: safeCount().positive(),
      size: safeCount().positive(),
    })
    .nullable(),
  watch: pullRequestWatchSchema.nullable(),
  /** Whether it is the one that `pullRequest` in the directory and `pullRequests.get` mean. */
  main: z.boolean(),
});
export type SessionPullLink = z.output<typeof pull>;

const issue = z.object({ ...linked, state: z.enum(["open", "closed"]) });
export type SessionIssueLink = z.output<typeof issue>;

const stack = z.object({
  id: boundedText(500),
  repository,
  /** The branch its lowest layer targets. */
  base,
  /** All its layers on the forge. It can be more than `pulls` holds. */
  size: safeCount().positive(),
  /** The numbers of its linked layers, bottom first. */
  pulls: z.array(number).max(maxSessionLinks),
});
export type SessionLinkStack = z.output<typeof stack>;

const list = z.object({
  /** Most urgent first. The layers of one stack stay together, bottom first. */
  pulls: z.array(pull).max(maxSessionLinks),
  issues: z.array(issue).max(maxSessionLinks),
  stacks: z.array(stack).max(maxSessionLinks),
});
export type SessionLinks = z.output<typeof list>;

const session = z.object({ session: entityIdSchema });
const item = z.object({ kind, repository, number });

export const linkMethods = {
  "links.list": { params: session, result: list },
  "links.refresh": {
    params: session.extend({ force: z.boolean().optional() }),
    result: list.extend({
      problems: z
        .array(item.extend({ code: boundedText(64), message: z.string().max(2000) }))
        .max(2 * maxSessionLinks),
    }),
  },
  "links.get": {
    params: session.extend({ repository, number }),
    result: z.object({ link: pull, pullRequest: pullRequestSchema }),
  },
  "links.add": {
    params: session
      .extend({
        number: number.optional(),
        /** The session's own repository when absent. */
        repository: repository.optional(),
        url: boundedText(maxLinkAddressLength).optional(),
      })
      .refine(
        ({ number, repository, url }) =>
          (number === undefined) !== (url === undefined) &&
          (repository === undefined || number !== undefined),
        "expected a number or an address",
      ),
    result: z.object({ added: item, links: list }),
  },
  "links.remove": {
    params: session.extend(item.shape),
    result: z.object({ links: list }),
  },
};
