import {
  errorCode,
  jobNameSchema,
  safeCount,
  terminalColsSchema,
  terminalIdSchema,
  terminalRowsSchema,
  type Terminal,
} from "@whaleshark/protocol";
import { z } from "zod";
import { MethodError } from "../method-error.ts";
import { jobExit } from "../terminals/jobs.ts";
import { maxReadLines } from "../terminals/host-protocol.ts";
import { maxWaitTextLength, type WaitCondition } from "../terminals/output-waits.ts";
import { unsupportedJobs, type Terminals } from "../terminals/terminals.ts";
import { invalidInputText } from "./calls.ts";
import {
  defineTool,
  encodedBytes,
  maxResultBytes,
  textInput,
  type ToolCall,
  type ToolEntry,
  type ToolErrorCode,
  type ToolOutcome,
} from "./catalogue.ts";

const unavailable = "The terminal service is unavailable.";
const notFound = "No terminal in this session has that id.";

function failure(code: ToolErrorCode, message: string): ToolOutcome {
  return { error: `${code}: ${message}`, code };
}

function terminalTool<Input>(
  entry: Pick<ToolEntry<Input>, "name" | "title" | "description" | "input" | "askFirst"> & {
    run: (
      terminals: Terminals,
      call: ToolCall<Input>,
      started: number,
    ) => Promise<ToolOutcome> | ToolOutcome;
  },
): ToolEntry {
  return defineTool<Input>({
    ...entry,
    area: "terminals",
    core: false,
    needsTurn: false,
    async run(call) {
      const started = call.now();
      const { terminals } = call;
      if (terminals === undefined) return failure(errorCode.terminalsUnavailable, unavailable);
      try {
        await terminals.settled();
        call.signal.throwIfAborted();
        return await entry.run(terminals, call, started);
      } catch (error) {
        if (error instanceof MethodError) {
          switch (error.code) {
            case errorCode.notFound:
              return failure(error.code, notFound);
            case errorCode.terminalExited:
              return failure(error.code, "The terminal has exited or was lost.");
            case errorCode.terminalBusy:
              return failure(error.code, "The terminal input or the server's wait queue is full.");
            case errorCode.terminalsUnavailable:
              if (error.message === unsupportedJobs) return failure(error.code, error.message);
              break;
            case errorCode.tooManyTerminals:
              return failure(error.code, error.message);
          }
        }
        return failure(errorCode.terminalsUnavailable, unavailable);
      }
    },
  });
}

function find(terminals: Terminals, session: string, id: string): Terminal {
  const terminal = terminals.list({ session }).find((item) => item.id === id);
  if (terminal === undefined) throw new MethodError(errorCode.notFound, notFound);
  return terminal;
}

function summary({ id, name, title, startedBy, state, exit, cols, rows, offset }: Terminal) {
  return { id, name, title, startedBy, state, exit, cols, rows, offset };
}

function json(value: object): ToolOutcome {
  return { text: JSON.stringify(value) };
}

const list = terminalTool({
  name: "terminal_list",
  title: "List terminals",
  description:
    "List this session's terminals, including the user's. Returns their ids, names, titles, who started them, state, exit status, size and output offset. Set jobs to true for open jobs and up to ten recent closed jobs instead.",
  input: z.strictObject({ jobs: z.boolean().optional() }),
  askFirst: false,
  run(terminals, { session, input }) {
    if (!input.jobs) return json({ terminals: terminals.list({ session }).map(summary) });
    const all = terminals.jobs?.list(session) ?? [];
    const jobs = all.filter((job) => !job.closed);
    const limit = jobs.length + 10;
    while (jobs.length < limit && jobs.length < all.length) {
      if (
        encodedBytes({ jobs: [...jobs, all[jobs.length]], omitted: all.length - jobs.length - 1 }) >
        maxResultBytes
      )
        break;
      jobs.push(all[jobs.length]!);
    }
    return json({ jobs, omitted: all.length - jobs.length });
  },
});

const create = terminalTool({
  name: "terminal_create",
  title: "Start a terminal",
  description:
    "Start a shell in this session and return its terminal details. At the limit of 8 terminals, this replaces the oldest exited agent terminal. Set job to a short name to receive a message with the outcome and last 50 lines when the shell exits. Use terminal_send with enter and append ; exit on POSIX. Without shell exit the job keeps running until closed or archived.",
  input: z.strictObject({
    job: jobNameSchema.optional(),
    cols: terminalColsSchema.default(120),
    rows: terminalRowsSchema.default(30),
  }),
  askFirst: true,
  async run(terminals, { session, input, signal }) {
    const terminal = await terminals.create({ session }, input, "agent", signal, input.job);
    return json({ ...summary(terminal), job: terminal.job });
  },
});

const send = terminalTool({
  name: "terminal_send",
  title: "Type into a terminal",
  description:
    'Type text into a terminal in this session. Set enter to append a carriage return. Control characters pass through unchanged, e.g. "\\u0003" (\\^C) sends Ctrl+C. Only the user may answer a password prompt. Never type a password. Pass the returned offset as after to terminal_wait to wait for command output.',
  input: z.strictObject({
    terminal: terminalIdSchema,
    text: textInput(16_384),
    enter: z.boolean().default(false),
  }),
  askFirst: true,
  async run(terminals, { session, input }) {
    const { id, offset } = find(terminals, session, input.terminal);
    await terminals.input(id, input.enter ? input.text + "\r" : input.text, "agent");
    return json({ offset });
  },
});

function screenResult(lines: string[], fields: object, more?: boolean): ToolOutcome {
  const result = (start: number, text: string) => ({
    ...fields,
    text,
    more: more === undefined ? undefined : more || start > 0,
    linesOmitted: more === undefined && start === 0 ? undefined : start,
  });
  let start = lines.length;
  let text = "";
  while (start > 0) {
    const next = lines[start - 1] + (start === lines.length ? "" : "\n" + text);
    if (encodedBytes(result(start - 1, next)) > maxResultBytes) break;
    text = next;
    start--;
  }
  if (lines.length === 0 || start < lines.length) return json(result(start, text));

  const cut = { ...result(start - 1, ""), cut: true };
  let remaining = maxResultBytes - encodedBytes(cut);
  for (const character of lines[start - 1]!) {
    remaining -= encodedBytes(character) - 2;
    if (remaining < 0) break;
    cut.text += character;
  }
  return json(cut);
}

const read = terminalTool({
  name: "terminal_read",
  title: "Read a terminal screen",
  description:
    "Read the last lines of screen and scrollback as the user sees them. Returns text, cursor, altScreen, state, exit status and offset. Page back with skip if more is true. linesOmitted counts older lines dropped to fit 8 KiB. A single shortened line has cut set to true. For a closed job, returns closed and retained text or unavailable, without a cursor or offset.",
  input: z.strictObject({
    terminal: terminalIdSchema,
    lines: z.int().min(1).max(200).default(50),
    skip: z
      .int()
      .min(0)
      .max(maxReadLines - 1)
      .default(0),
  }),
  askFirst: false,
  async run(terminals, { session, input }) {
    const { lines, skip } = input;
    const job = terminals.jobs?.retained(session, input.terminal);
    if (job) {
      const saved = job.output?.split("\n") ?? [];
      const end = Math.max(0, saved.length - skip);
      return screenResult(
        saved.slice(Math.max(0, end - lines), end),
        {
          closed: true,
          state: job.state,
          exit: jobExit(job),
          ...(job.output === null && { unavailable: true }),
        },
        end > lines,
      );
    }
    const { id } = find(terminals, session, input.terminal);
    if (terminals.jobs?.unavailable(id)) {
      const { state, exit } = find(terminals, session, id);
      return json({ state, exit, unavailable: true, text: "" });
    }
    const screen = await terminals.read(id, Math.min(maxReadLines, lines + skip + 1));
    const { state, exit } = find(terminals, session, id);
    const end = Math.max(0, screen.lines.length - skip);
    return screenResult(
      screen.lines.slice(Math.max(0, end - lines), end),
      { cursor: screen.cursor, altScreen: screen.alternate, state, exit, offset: screen.offset },
      end > lines,
    );
  },
});

const maxWaitMs = 60_000;

const waitInput = z
  .strictObject({
    terminal: terminalIdSchema,
    for: z.enum(["output", "quiet", "text", "exit"]).meta({ maxLength: 6 }),
    after: safeCount().optional(),
    text: textInput(maxWaitTextLength).optional(),
    quietMs: z.int().min(200).max(10_000).optional(),
    timeoutMs: z.int().min(100).max(maxWaitMs).default(30_000),
    lines: z.int().min(0).max(200).default(30),
  })
  .refine((input) => (input.for === "text") === (input.text !== undefined), { path: ["text"] })
  .refine((input) => input.for === "quiet" || input.quietMs === undefined, { path: ["quietMs"] });

function condition(input: z.output<typeof waitInput>, after: number): WaitCondition {
  switch (input.for) {
    case "output":
      return { kind: "output", after };
    case "text":
      return { kind: "text", text: input.text!, after };
    case "quiet":
      return { kind: "quiet", quietMs: input.quietMs ?? 1000 };
    case "exit":
      return { kind: "exit" };
  }
}

const wait = terminalTool({
  name: "terminal_wait",
  title: "Wait on a terminal",
  description:
    "Pass the offset from terminal_send as after to wait for command output. Otherwise start at the current offset. Wait for output, literal case-sensitive text, quiet for quietMs (default 1000) or shell exit. Use quiet when the command has no known end marker. Returns outcome, offset, exit status on exit and the last lines of screen text. Set lines to 0 to omit text. Text is empty if the 60-second deadline leaves no time to read the screen.",
  input: waitInput,
  askFirst: false,
  async run(terminals, { session, input, signal, now }, started) {
    const deadline = started + maxWaitMs;
    const { id, offset } = find(terminals, session, input.terminal);
    const after = input.after ?? offset;
    if (after > offset) {
      return { error: invalidInputText([{ path: ["after"] }]), code: errorCode.invalidParams };
    }
    const timeout = Math.min(input.timeoutMs, Math.max(0, deadline - now()));
    const result = await terminals.waitFor(id, condition(input, after), timeout, signal);
    if (result.kind === "closed") return failure(errorCode.notFound, notFound);
    const outcome = result.kind === "text" ? "matched" : result.kind;
    const exit = outcome === "exited" ? find(terminals, session, id).exit : undefined;
    const fields = { outcome, offset: result.offset, exit };
    if (outcome === "lost" || input.lines === 0) return json({ ...fields, text: "" });
    try {
      const screen = await terminals.read(id, input.lines, deadline);
      return screenResult(screen.lines, fields);
    } catch (error) {
      if (error instanceof MethodError && error.code === errorCode.timedOut) {
        return json({ ...fields, text: "" });
      }
      if (find(terminals, session, id).state === "lost") {
        return json({ outcome: "lost", offset: result.offset, text: "" });
      }
      throw error;
    }
  },
});

export const terminalTools = [list, create, send, read, wait];
