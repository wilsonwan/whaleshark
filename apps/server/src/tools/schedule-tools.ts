import {
  agentIdSchema,
  errorCode,
  maxBaseNameBytes,
  maxModelIdLength,
  maxNoticeLength,
  maxThinkingLevelIdLength,
  modelIdSchema,
  scheduleIdSchema,
  scheduleMethods,
  thinkingLevelIdSchema,
  weekdays,
  type Schedule,
} from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import { ScheduleLimitError, onceRange } from "../schedules/limits.ts";
import { scheduleChoices } from "../schedules/delivery.ts";
import { ActionError, sender } from "../sessions.ts";
import { textInput, type ToolSessions } from "./catalogue.ts";
import { pageFrom } from "./session-results.ts";
import {
  branchName,
  checkValues,
  resolveWorktree,
  tool,
  type Conversation,
} from "./session-tools.ts";

const definitionLimits = new Map([
  ["name", "1 to 60 characters for the name"],
  ["prompt", "1 to 8,000 characters for the prompt"],
  ["trigger.time.at", onceRange],
  ["trigger.time", "daily times at least 15 minutes apart"],
]);

const idInput = z.strictObject({ id: scheduleIdSchema.length(22) });
const createInput = z.strictObject({
  name: textInput(60).regex(/^[^\p{Cc}]+$/u),
  prompt: textInput(8000).regex(/\S/u),
  check: textInput(16384)
    .regex(/^[^\0\p{Cs}]+$/u)
    .optional(),
  when: z.union([
    z.strictObject({
      at: z
        .string()
        .max(29)
        .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/)
        .refine((value) => z.iso.datetime({ offset: true }).safeParse(value).success),
    }),
    z.strictObject({ everyMinutes: z.int().min(15).max(10080) }),
    z.strictObject({
      daily: z.strictObject({
        times: z
          .array(
            z
              .string()
              .length(5)
              .regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          )
          .min(1)
          .max(24),
        days: z
          .array(z.enum(weekdays).meta({ maxLength: 3 }))
          .min(1)
          .max(7),
        zone: textInput(64),
      }),
    }),
  ]),
  target: z.union([
    z.literal("self").meta({ maxLength: 4 }),
    z.strictObject({
      new: z.strictObject({
        agent: agentIdSchema.optional(),
        model: modelIdSchema.max(maxModelIdLength).optional(),
        thinkingLevel: thinkingLevelIdSchema.max(maxThinkingLevelIdLength).optional(),
        worktree: z.boolean().optional(),
        baseBranch: branchName(maxBaseNameBytes).optional(),
      }),
    }),
  ]),
});

type Input = z.output<typeof createInput>;

function triggerTime(when: Input["when"]): Schedule["trigger"]["time"] {
  if ("at" in when) return { kind: "once", at: Date.parse(when.at) };
  if ("everyMinutes" in when) return { kind: "every", minutes: when.everyMinutes };
  return { kind: "daily", ...when.daily };
}

function targetFor(
  server: Conversation,
  caller: string,
  target: Input["target"],
): Schedule["target"] {
  const { data } = server.session(caller);
  if (data.parent)
    throw new ActionError(errorCode.notAllowed, "A subagent cannot make an automation");
  if (target === "self") return { kind: "self", session: caller };
  const { agent = data.agent, model, thinkingLevel } = target.new;
  const { worktree, base } = resolveWorktree(server, data.project, target.new);
  return {
    kind: "new",
    project: data.project,
    agent,
    model,
    thinkingLevel,
    ...(worktree && { worktree: { base } }),
  };
}

function describe(time: Schedule["trigger"]["time"]) {
  if (time.kind === "once") return "once at " + new Date(time.at).toISOString();
  if (time.kind === "every") return "every " + time.minutes + " minutes";
  return (
    (time.days.length === 7 ? "every day" : time.days.join(", ")) +
    " at " +
    time.times.join(", ") +
    " (" +
    time.zone +
    ")"
  );
}

function recipient(target: Schedule["target"], caller: string) {
  if (target.kind === "self")
    return target.session === caller ? "this session" : "another session in this project";
  return (
    "a new " +
    target.agent +
    " session in this project" +
    (target.worktree ? " in a new worktree" : "")
  );
}

function cleaner(server: Conversation, caller: string, schedule: Schedule) {
  const creator = schedule.createdBy.kind === "agent" ? schedule.createdBy.session : undefined;
  const target = schedule.target.kind === "self" ? schedule.target.session : undefined;
  return (value: string, limit: number) => {
    for (const id of new Set([target, creator, caller])) if (id) value = server.scrub(id, value);
    return cutString(value.replace(/\p{Cc}/gu, " "), limit);
  };
}

function notice(
  server: Conversation,
  sessions: ToolSessions,
  caller: string,
  schedule: Schedule,
  action: string,
) {
  const clean = cleaner(server, caller, schedule);
  sessions.addNotice(
    caller,
    clean(
      `${action} the automation "${schedule.name}": ${describe(schedule.trigger.time)}, ${recipient(schedule.target, caller)}.`,
      maxNoticeLength,
    ),
  );
}

function own(server: Conversation, caller: string, id: string) {
  checkValues(server, caller, [id]);
  const row = server.schedules.visible(server.session(caller).data.project, id)[0];
  if (!row) throw new ActionError(errorCode.notFound, "No such automation");
  const { createdBy } = row.schedule;
  if (createdBy.kind !== "agent" || createdBy.session !== caller)
    throw new ActionError(
      errorCode.notAllowed,
      "You can change only automations made by this session",
    );
  return row.schedule;
}

export const scheduleTools = [
  tool({
    name: "schedule_create",
    area: "schedules",
    askFirst: true,
    title: "Create an automation",
    description:
      "Create an automation, which sends a prompt on a schedule to this session or a new session in this project. Give at as an ISO date and time with seconds and its offset (Z or ±HH:MM). A check script needs separate user approval. Returns the automation id and next due time.",
    input: createInput,
    async run(server, caller, input, signal, _log, _started, sessions) {
      const target = targetFor(server, caller, input.target);
      const time = triggerTime(input.when);
      const validate = () => {
        checkValues(server, caller, [
          input.check,
          ...("at" in input.when ? [input.when.at] : []),
          ...(time.kind === "daily" ? [time.zone, ...time.days, ...time.times] : []),
          ...scheduleChoices(target),
        ]);
        const parsed = scheduleMethods["schedules.create"].params.safeParse({
          name: server.scrub(caller, input.name),
          prompt: server.scrub(caller, input.prompt),
          enabled: true,
          script: input.check,
          trigger: { kind: "time", time },
          target,
        });
        if (!parsed.success) {
          const message = "Check the automation text, time spacing, model and worktree choices";
          for (const issue of parsed.error.issues) {
            const limit = definitionLimits.get(issue.path.join("."));
            if (limit) throw new ScheduleLimitError("invalid_input", message, limit);
          }
          throw new ActionError("invalid_input", message);
        }
        return parsed.data;
      };
      const params = validate();
      const { schedule } = await server.schedules.create(
        params,
        { kind: "agent", session: caller },
        {
          [sender]: {
            session: caller,
            signal,
            check: () => {
              const clean = validate();
              params.name = clean.name;
              params.prompt = clean.prompt;
            },
          },
        },
      );
      notice(server, sessions, caller, schedule, "Set");
      const clean = cleaner(server, caller, schedule);
      return {
        id: schedule.id,
        nextDueAt: schedule.nextDueAt,
        ...(time.kind === "daily" && {
          localTime: clean(
            new Date(schedule.nextDueAt!).toLocaleString("en-GB", { timeZone: time.zone }) +
              " (" +
              time.zone +
              ")",
            300,
          ),
        }),
        ...(schedule.check && {
          note: clean("Its check script runs only after the user approves it in Automations.", 300),
        }),
      };
    },
  }),
  tool({
    name: "schedule_list",
    area: "schedules",
    title: "List project automations",
    description:
      "List automations in this project with their next due time, last run and whether this session made them. Pass next as offset for another page.",
    input: z.strictObject({ offset: z.int().min(0).max(100).optional() }),
    run(server, caller, { offset = 0 }) {
      const rows = server.schedules.visible(server.session(caller).data.project);
      const end = offset + 25;
      return pageFrom(
        rows.slice(0, end),
        offset,
        ({ schedule, lastRun }) => {
          const { id, name, enabled, createdBy, nextDueAt } = schedule;
          const clean = cleaner(server, caller, schedule);
          checkValues(server, caller, [id]);
          return {
            id,
            name: clean(name, 60),
            madeByThisSession: createdBy.kind === "agent" && createdBy.session === caller,
            enabled,
            trigger: clean(describe(schedule.trigger.time), 300),
            target: clean(recipient(schedule.target, caller), 300),
            nextDueAt,
            lastRun,
          };
        },
        (schedules, next) => ({ schedules, next: next ?? (rows.length > end ? end : null) }),
      );
    },
  }),
  tool({
    name: "schedule_delete",
    area: "schedules",
    askFirst: true,
    title: "Delete an automation",
    description: "Delete an automation made by this session. Returns whether it was deleted.",
    input: idInput,
    run(server, caller, { id }, _signal, _log, _started, sessions) {
      const schedule = own(server, caller, id);
      server.schedules.delete(id);
      notice(server, sessions, caller, schedule, "Deleted");
      return { deleted: true };
    },
  }),
  tool({
    name: "schedule_run_now",
    area: "schedules",
    askFirst: true,
    title: "Run an automation now",
    description:
      "Run this session’s automation now, even if disabled, without moving its next due time. Allow 60 seconds between manual runs. Returns the run id and outcome so far.",
    input: idInput,
    run(server, caller, { id }, _signal, _log, _started, sessions) {
      const schedule = own(server, caller, id);
      const { run } = server.schedules.runNow(id, "tool");
      notice(server, sessions, caller, schedule, "Ran");
      return { id: run.id, outcome: run.outcome };
    },
  }),
];
