import {
  agentIdSchema,
  errorCode,
  maxAgentTextLength,
  maxBaseNameBytes,
  maxEntityIdLength,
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
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import { ScheduleLimitError, onceRange } from "../schedules/limits.ts";
import { scheduleChoices } from "../schedules/delivery.ts";
import { scriptCheck } from "../schedules/store.ts";
import { nextTime } from "../schedules/time.ts";
import { ActionError, activeSender, sender } from "../sessions.ts";
import { textInput, type ToolCall, type ToolSessions } from "./catalogue.ts";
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
const nameInput = textInput(60).regex(/^[^\p{Cc}]+$/u);
const promptInput = textInput(8000).regex(/\S/u);
const checkInput = textInput(16384).regex(/^(?:[\t\n]|[^\p{Cc}\p{Cs}])+$/u);
const whenInput = z.union([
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
]);
const createInput = z.strictObject({
  name: nameInput,
  prompt: promptInput,
  check: checkInput.optional(),
  when: whenInput,
  target: z.union([
    z.literal("self").meta({ maxLength: 4 }),
    z.strictObject({
      new: z.strictObject({
        folder: textInput(maxEntityIdLength).optional(),
        agent: agentIdSchema.optional(),
        model: modelIdSchema.max(maxModelIdLength).optional(),
        thinkingLevel: thinkingLevelIdSchema.max(maxThinkingLevelIdLength).optional(),
        worktree: z.boolean().optional(),
        baseBranch: branchName(maxBaseNameBytes).optional(),
      }),
    }),
  ]),
});

const updateInput = z
  .strictObject({
    id: scheduleIdSchema.length(22),
    name: nameInput.optional(),
    prompt: promptInput.optional(),
    check: checkInput.nullable().optional(),
    when: whenInput.optional(),
    enabled: z.boolean().optional(),
  })
  .refine((input) => Object.keys(input).length > 1);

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
  if (data.mission?.part) server.missions.refuseStart(caller);
  if (target === "self") return { kind: "self", session: caller };
  const { folder } = target.new;
  if (folder !== undefined && !data.mission)
    throw new ActionError(
      "invalid_input",
      "Only the coordinator of a project chooses a folder. Leave folder out: the sessions work in yours",
    );
  checkValues(server, caller, [folder]);
  if (data.mission) server.missions.checkMayStart(caller);
  const own = data.mission
    ? server.missions.scheduled.choices(caller, folder)
    : { folder: data.project, agent: data.agent };
  const { agent = own.agent, model, thinkingLevel } = target.new;
  const { worktree, base } = resolveWorktree(server, own.folder, target.new);
  return {
    kind: "new",
    project: own.folder,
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

function agentName(server: Conversation, agent: string) {
  try {
    return cutString(server.adapter(agent).name, maxAgentTextLength);
  } catch {
    return agent;
  }
}

function recipient(
  server: Conversation,
  { target, createdBy }: Pick<Schedule, "target" | "createdBy">,
  caller: string,
) {
  if (target.kind === "self")
    return target.session === caller ? "this session" : "another session in this project";
  const { scheduled } = server.missions;
  const mission = scheduled.missionOf({ target, createdBy });
  if (mission !== undefined) {
    const folder = scheduled.folderName(mission, target);
    return [
      server.session(caller).data.mission?.id === mission
        ? "a new thread of this project"
        : "a new thread of another project",
      `with ${agentName(server, target.agent)}`,
      ...(folder === undefined ? [] : [`in the folder ${folder}`]),
      ...(target.worktree ? ["in a new worktree"] : []),
    ].join(", ");
  }
  return (
    "a new " +
    agentName(server, target.agent) +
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

function firstTime(at: number | null, zone?: string) {
  return at === null
    ? undefined
    : new Date(at).toLocaleString("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
        timeZone: zone,
      });
}

function whenWords(schedule: Pick<Schedule, "trigger" | "enabled" | "nextDueAt">) {
  const { time } = schedule.trigger;
  const text = time.kind === "once" ? "once, " + firstTime(time.at)! : describe(time);
  if (!schedule.enabled) return text + ". It is turned off";
  const next =
    time.kind === "once"
      ? undefined
      : firstTime(schedule.nextDueAt, time.kind === "daily" ? time.zone : undefined);
  return next ? `${text}, next ${next}` : text;
}

async function askPerson(
  server: Conversation,
  { sessions, session, signal }: Pick<ToolCall<never>, "sessions" | "session" | "signal">,
  question: {
    tool: string;
    title: string;
    allow: string;
    newName?: string;
    schedule: Pick<
      Schedule,
      "enabled" | "nextDueAt" | "trigger" | "target" | "createdBy" | "prompt" | "check"
    >;
  },
) {
  const { schedule, tool, title, allow, newName } = question;
  const { check } = schedule;
  const input = [
    ...(newName === undefined ? [] : [`New name: ${newName}`]),
    `When: ${whenWords(schedule)}`,
    `Where: ${recipient(server, schedule, session)}`,
    ...(check ? [`Script that runs first, on this computer:\n${check.script}`] : []),
    `Message to the agent:\n${schedule.prompt}`,
  ].join("\n\n");
  const answer = await sessions.askForApproval(
    session,
    {
      kind: "approval",
      title,
      reason: check
        ? "The script runs each time, without asking again. It decides whether the message is sent."
        : null,
      subject: { kind: "tool", name: tool, input },
      choices: [
        { id: "allow", label: allow, allows: true },
        { id: "deny", label: "Deny", allows: false },
      ],
    },
    signal,
  );
  signal.throwIfAborted();
  if (!answer.allows) throw new ActionError(errorCode.notAllowed, "The person did not allow this");
}

function mustAsk(server: Conversation, caller: string, runsScript: boolean) {
  const { mode } = server.session(caller);
  return mode === "ask" || mode === "accept-edits" || (mode === "auto" && runsScript);
}

function localTime(schedule: Schedule, clean: (value: string, limit: number) => string) {
  const { time } = schedule.trigger;
  if (time.kind !== "daily" || schedule.nextDueAt === null) return {};
  const at = new Date(schedule.nextDueAt).toLocaleString("en-GB", { timeZone: time.zone });
  return { localTime: clean(`${at} (${time.zone})`, 300) };
}

function invalid(issues: readonly z.core.$ZodIssue[]): never {
  const message = "Check the automation text, time spacing, model and worktree choices";
  for (const issue of issues) {
    const limit = definitionLimits.get(issue.path.join("."));
    if (limit) throw new ScheduleLimitError("invalid_input", message, limit);
  }
  throw new ActionError("invalid_input", message);
}

function timeChoices(when: Input["when"] | undefined) {
  if (!when) return [];
  if ("at" in when) return [when.at];
  return "daily" in when ? [when.daily.zone, ...when.daily.days, ...when.daily.times] : [];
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
      `${action} the automation "${schedule.name}": ${describe(schedule.trigger.time)}, ${recipient(server, schedule, caller)}.`,
      maxNoticeLength,
    ),
  );
}

function own(server: Conversation, caller: string, id: string) {
  checkValues(server, caller, [id]);
  const row = server.schedules.visible(server.session(caller).data.project, id, caller)[0];
  if (!row) throw new ActionError(errorCode.notFound, "No such automation");
  const { createdBy } = row.schedule;
  if (createdBy.kind !== "agent" || createdBy.session !== caller)
    throw new ActionError(
      errorCode.notAllowed,
      "You can change only automations made by this session",
    );
  return row.schedule;
}

async function allowed(
  server: Conversation,
  sessions: ToolSessions,
  caller: string,
  signal: AbortSignal,
  id: string,
  action: { tool: string; title: (name: string) => string; allow: string; runsScript: boolean },
) {
  const schedule = own(server, caller, id);
  if (!mustAsk(server, caller, action.runsScript && !!schedule.check)) return schedule;
  const clean = cleaner(server, caller, schedule);
  checkValues(server, caller, [schedule.check?.script]);
  await askPerson(
    server,
    { sessions, session: caller, signal },
    {
      tool: action.tool,
      title: action.title(clean(schedule.name, 60)),
      allow: action.allow,
      schedule: { ...schedule, prompt: server.scrub(caller, schedule.prompt) },
    },
  );
  activeSender({ [sender]: { session: caller, signal } });
  const current = own(server, caller, id);
  if (current.updatedAt !== schedule.updatedAt)
    throw new ActionError(errorCode.conflict, "The automation changed in the meantime");
  return current;
}

export const scheduleTools = [
  tool({
    name: "schedule_create",
    area: "schedules",
    askFirst: true,
    asksPerson: true,
    title: "Create an automation",
    description:
      "Create an automation, which sends a prompt on a schedule to this session or a new session in this project. Give at as an ISO date and time with seconds and its offset (Z or ±HH:MM). An optional check is a shell script that runs first each time: exit 0 sends the prompt with its output, exit 1 means there is no work. For the coordinator of a project, a new session is a new thread of it, in the folder with the id in folder; agent and model left out follow the project. Returns the automation id and next due time.",
    input: createInput,
    async run(server, caller, input, signal, _log, _started, sessions) {
      const target = targetFor(server, caller, input.target);
      const createdBy = { kind: "agent", session: caller } as const;
      const time = triggerTime(input.when);
      const validate = () => {
        checkValues(server, caller, [
          input.check,
          ...timeChoices(input.when),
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
        return parsed.success ? parsed.data : invalid(parsed.error.issues);
      };
      const params = validate();
      const { schedule } = await server.schedules.create(
        params,
        createdBy,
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
        async () => {
          if (!mustAsk(server, caller, !!input.check)) return;
          await askPerson(
            server,
            { sessions, session: caller, signal },
            {
              tool: "schedule_create",
              title: `Make the automation “${params.name}”?`,
              allow: "Make it",
              schedule: {
                ...params,
                createdBy,
                nextDueAt: nextTime(time, server.clock.now()),
                check: scriptCheck(input.check),
              },
            },
          );
        },
      );
      notice(server, sessions, caller, schedule, "Set");
      const clean = cleaner(server, caller, schedule);
      return {
        id: schedule.id,
        nextDueAt: schedule.nextDueAt,
        ...localTime(schedule, clean),
      };
    },
  }),
  tool({
    name: "schedule_update",
    area: "schedules",
    askFirst: true,
    asksPerson: true,
    title: "Change an automation",
    description:
      "Change an automation made by this session: its name, prompt, check script (null removes it), time, or whether it is on. Give only what changes; its history of runs stays. Use it instead of deleting and creating again. Fields are as in schedule_create. Returns whether it is on and its next due time.",
    input: updateInput,
    async run(server, caller, input, signal, _log, _started, sessions) {
      own(server, caller, input.id);
      const clean = () => {
        checkValues(server, caller, [input.check, ...timeChoices(input.when)]);
        const parsed = scheduleMethods["schedules.update"].params.safeParse({
          id: input.id,
          ...(input.name !== undefined && { name: server.scrub(caller, input.name) }),
          ...(input.prompt !== undefined && { prompt: server.scrub(caller, input.prompt) }),
          ...(input.check !== undefined && { script: input.check }),
          ...(input.when && { trigger: { kind: "time", time: triggerTime(input.when) } }),
          ...(input.enabled !== undefined && { enabled: input.enabled }),
        });
        return parsed.success ? parsed.data : invalid(parsed.error.issues);
      };
      const params = clean();
      const { schedule } = await server.schedules.update(params, async (proposal, current) => {
        const script = proposal.check?.script;
        const runsScript =
          script !== undefined &&
          (script !== current.check?.script ||
            !isDeepStrictEqual(proposal.trigger, current.trigger) ||
            (proposal.enabled && !current.enabled));
        if (mustAsk(server, caller, runsScript)) {
          const scrubbed = cleaner(server, caller, current);
          checkValues(server, caller, [script]);
          await askPerson(
            server,
            { sessions, session: caller, signal },
            {
              tool: "schedule_update",
              title: `Change the automation “${scrubbed(current.name, 60)}”?`,
              allow: "Change it",
              ...(proposal.name !== current.name && { newName: proposal.name }),
              schedule: { ...proposal, prompt: server.scrub(caller, proposal.prompt) },
            },
          );
        }
        activeSender({ [sender]: { session: caller, signal } });
        own(server, caller, input.id);
        if (!isDeepStrictEqual(clean(), params))
          throw new ActionError("invalid_input", "The text holds a secret. Leave it out");
      });
      notice(server, sessions, caller, schedule, schedule.enabled ? "Changed" : "Turned off");
      const { id, enabled, nextDueAt } = schedule;
      return { id, enabled, nextDueAt, ...localTime(schedule, cleaner(server, caller, schedule)) };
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
      const { project } = server.session(caller).data;
      const rows = server.schedules.visible(project, undefined, caller);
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
            target: clean(recipient(server, schedule, caller), 300),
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
    asksPerson: true,
    title: "Delete an automation",
    description: "Delete an automation made by this session. Returns whether it was deleted.",
    input: idInput,
    async run(server, caller, { id }, signal, _log, _started, sessions) {
      const schedule = await allowed(server, sessions, caller, signal, id, {
        tool: "schedule_delete",
        title: (name) => `Delete the automation “${name}”?`,
        allow: "Delete it",
        runsScript: false,
      });
      server.schedules.delete(id);
      notice(server, sessions, caller, schedule, "Deleted");
      return { deleted: true };
    },
  }),
  tool({
    name: "schedule_run_now",
    area: "schedules",
    askFirst: true,
    asksPerson: true,
    title: "Run an automation now",
    description:
      "Run this session’s automation now, even if disabled, without moving its next due time. Allow 60 seconds between manual runs. Returns the run id and outcome so far.",
    input: idInput,
    async run(server, caller, { id }, signal, _log, _started, sessions) {
      const schedule = await allowed(server, sessions, caller, signal, id, {
        tool: "schedule_run_now",
        title: (name) => `Run the automation “${name}” now?`,
        allow: "Run it",
        runsScript: true,
      });
      const { run } = server.schedules.runNow(id, "tool");
      notice(server, sessions, caller, schedule, "Ran");
      return { id: run.id, outcome: run.outcome };
    },
  }),
];
