import {
  maxTerminalFrameBytes,
  maxTerminalInputBytes,
  maxTerminalSnapshotBytes,
  maxTerminalTitleLength,
  maxTerminals,
  maxTerminalsPerTarget,
  terminalInputSchema,
  terminalSizeSchema,
  type Terminal,
} from "@whaleshark/protocol";
import { plainText } from "../git/paths";
import { type SessionSource, failed, ok, type Failure, type Outcome } from "../sessions";
import type { Change, Frame, TerminalPort, TerminalSource } from "./source";

const encode = (text: string) => new TextEncoder().encode(text);
const colors =
  Array.from({ length: 16 }, (_, i) => `\x1b[${i < 8 ? 30 + i : 82 + i}mcolour ${i}\x1b[0m`).join(
    " ",
  ) + "\r\n\x1b[1mbold \x1b[3mitalic \x1b[4munderline\x1b[0m";
const longLines = Array.from({ length: 5000 }, (_, i) => "line " + (i + 1));
const longOutput = longLines.join("\r\n");
const clear = "\x1b[2J\x1b[H\x1b[3J";

function shell(initial: Terminal, changed: (terminal: Terminal) => void) {
  let record = initial;
  const prompt = plainText(initial.folder) + " $ ";
  const listeners = new Set<(frame: Frame) => void>();
  let history: { text: string; bytes: number }[] = [];
  let historyBytes = 0;
  function remember(text: string) {
    const bytes = encode(text).length + 2;
    history.push({ text, bytes });
    historyBytes += bytes;
    while (historyBytes > maxTerminalSnapshotBytes || history.length >= 1000 + record.rows)
      historyBytes -= history.shift()!.bytes;
  }
  let line: string[] = [];
  let cursor = 0;
  let length = 0;
  let escape = "";
  function send(bytes: Uint8Array, receive: (frame: Frame) => void) {
    for (let i = 0; i < bytes.length; i += maxTerminalFrameBytes)
      receive(bytes.slice(i, i + maxTerminalFrameBytes));
  }
  function update(patch: Partial<Terminal>) {
    record = { ...record, ...patch };
    changed(record);
    return record;
  }
  function run() {
    const command = line.join("");
    let reply = "";
    if (command === "clear") {
      history = [];
      historyBytes = 0;
    } else {
      if (command === "help") reply = "help ls clear colors long title <text> exit <code>";
      else if (command === "ls") reply = "README.md  src  package.json";
      else if (command === "colors") reply = colors;
      else if (command === "long") reply = longOutput;
      else if (command.startsWith("title "))
        record = {
          ...record,
          title: Array.from(command.slice(6)).slice(0, maxTerminalTitleLength).join(""),
        };
      else if (/^exit(?: \d+)?$/.test(command) && Number(command.slice(5)) <= 255)
        record = {
          ...record,
          state: "exited",
          exit: { code: Number(command.slice(5)), signal: null },
        };
      else if (command) reply = "command not found";
      if (command === "long") {
        history = longLines
          .slice(-(1000 + record.rows - 1))
          .map((text) => ({ text, bytes: text.length + 2 }));
        historyBytes = history.reduce((sum, row) => sum + row.bytes, 0);
      } else {
        remember(prompt + command);
        if (reply) for (const row of reply.split("\r\n")) remember(row);
      }
    }
    line = [];
    cursor = 0;
    length = 0;
    return (
      (command === "clear" ? clear : "\r\n" + (reply ? reply + "\r\n" : "")) +
      (record.state === "running" ? prompt : "")
    );
  }
  function type(text: string, agent = false) {
    let output = "";
    let offset = record.offset;
    function flush() {
      const bytes = encode(output);
      offset += bytes.length;
      for (const listener of listeners) send(bytes, listener);
      output = "";
    }
    for (const key of text) {
      if (record.state !== "running") break;
      if (key === "\x1b" || escape) {
        escape += key;
        if (escape === "\x1b" || escape === "\x1b[") continue;
        if (escape === "\x1b[D" && cursor > 0) {
          cursor--;
          output += escape;
        }
        if (escape === "\x1b[C" && cursor < line.length) {
          cursor++;
          output += escape;
        }
        escape = "";
        continue;
      }
      if (key === "\r" || key === "\n") {
        output += run();
        if (output.length >= maxTerminalFrameBytes) flush();
        continue;
      }
      if (key === "\b" || key === "\x7f") {
        if (cursor > 0) {
          length -= encode(line.splice(--cursor, 1)[0]!).length;
          output += "\b\x1b[P";
        }
      } else if (key >= " " && !/[\u0080-\u009f]/u.test(key)) {
        const bytes = key.length === 1 && key < "\x7f" ? 1 : encode(key).length;
        if (bytes + length > maxTerminalInputBytes) continue;
        if (cursor < line.length) output += "\x1b[@";
        output += key;
        line.splice(cursor++, 0, key);
        length += bytes;
      }
    }
    flush();
    update({
      offset,
      ...(agent && { agentInputAt: Date.now() }),
    });
  }
  return {
    get record() {
      return record;
    },
    update,
    type,
    subscribe(receive: (frame: Frame) => void) {
      const current =
        record.state === "exited"
          ? ""
          : prompt + line.join("") + (cursor < line.length ? `\x1b[${line.length - cursor}D` : "");
      let snapshot = current;
      let bytes = encode(current).length;
      for (let i = history.length - 1; i >= 0; i--) {
        const row = history[i]!.text + "\r\n";
        bytes += history[i]!.bytes;
        if (bytes > maxTerminalSnapshotBytes) break;
        snapshot = row + snapshot;
      }
      send(encode(snapshot), receive);
      listeners.add(receive);
      const timer =
        record.startedBy === "agent"
          ? setInterval(() => {
              if (record.state === "running" && !line.length) type("ls\r", true);
            }, 8000)
          : undefined;
      return {
        snapshotBytes: encode(snapshot).length,
        stop() {
          clearInterval(timer);
          listeners.delete(receive);
        },
      };
    },
  };
}

export function createMockTerminalSource(sessions: SessionSource, initial: Terminal[] = []) {
  const shells = new Map<string, ReturnType<typeof shell>>();
  const listeners = new Set<(event: Change) => void>();
  const notify = (event: Change) => {
    for (const listener of listeners) listener(event);
  };
  const add = (record: Terminal) => shells.set(record.id, shell(record, notify));
  for (const record of initial) add(record);
  let next = 0;
  const failures = new Map<keyof TerminalPort | "detach", Failure>();
  function failure(action: keyof TerminalPort | "detach") {
    const error = failures.get(action);
    failures.delete(action);
    if (error) return { ok: false, failure: error } as const;
  }
  const missing = () => failed<never>("Terminal not found.", "not_found");
  const source: TerminalSource = (_machine, _connection, session) => {
    const list = () =>
      [...shells.values()].map((s) => s.record).filter((t) => t.target.session === session);
    const find = (id: string) => {
      const item = shells.get(id);
      return item?.record.target.session === session ? item : undefined;
    };
    async function folder(): Promise<Outcome<string>> {
      const state = sessions.getState();
      const view = state?.sessions.find((s) => s.id === session);
      if (view?.worktree) {
        if (view.worktree.state !== "ready")
          return failed(
            "The session worktree is " + view.worktree.state + ".",
            "worktree_" + view.worktree.state,
          );
        const details = await sessions.worktreeDetails(session);
        return details.ok ? ok(details.value.sessionFolder) : details;
      }
      const path = state?.projects.find((p) => p.id === view?.project)?.path;
      return path ? ok(path) : failed("No session folder.", "not_found");
    }
    return {
      list: async () => failure("list") ?? ok({ terminals: list() }),
      watch(change) {
        const forward = (event: Change) => {
          if (!event || typeof event === "string" || event.target.session === session)
            change(event);
        };
        listeners.add(forward);
        return () => listeners.delete(forward);
      },
      async create(size, command) {
        const error = failure("create");
        if (error) return error;
        if (!terminalSizeSchema.safeParse(size).success)
          return failed("Invalid terminal size.", "invalid_params");
        const path = await folder();
        if (!path.ok) return path;
        const records = list();
        const running =
          command && records.find((t) => t.state === "running" && t.command?.line === command.line);
        if (running) return ok({ terminal: running });
        if (shells.size >= maxTerminals || records.length >= maxTerminalsPerTarget)
          return failed("Too many terminals. Close one first.", "too_many_terminals");
        let n = 1;
        while (records.some((t) => t.name === "Terminal " + n)) n++;
        let id: string;
        do id = "sample-" + ++next;
        while (shells.has(id));
        const terminal: Terminal = {
          id,
          name: command?.name ?? "Terminal " + n,
          command,
          target: { session },
          folder: path.value,
          ...size,
          createdAt: Date.now(),
          state: "running",
          startedBy: "user",
          agentInputAt: null,
          title: null,
          offset: 0,
        };
        add(terminal);
        notify(terminal);
        return ok({ terminal });
      },
      attach(id, receive) {
        const item = find(id);
        const error =
          failure("attach") ?? (!item || item.record.state === "lost" ? missing() : null);
        const stream = error ? undefined : item!.subscribe(receive);
        return {
          reply: Promise.resolve(
            error ??
              ok({
                terminal: item!.record,
                offset: item!.record.offset,
                snapshotBytes: stream!.snapshotBytes,
              }),
          ),
          async detach() {
            stream?.stop();
            return failure("detach") ?? ok({});
          },
        };
      },
      async input(id, data) {
        const error = failure("input");
        if (error) return error;
        const item = find(id);
        if (!item) return missing();
        if (item.record.state !== "running")
          return failed("That terminal has exited.", "terminal_exited");
        if (!terminalInputSchema.safeParse(data).success)
          return failed("Invalid terminal input.", "invalid_params");
        item.type(data);
        return ok({});
      },
      async resize(id, size) {
        const error = failure("resize");
        if (error) return error;
        const item = find(id);
        if (!item) return missing();
        if (item.record.state !== "running")
          return failed("That terminal has exited.", "terminal_exited");
        if (!terminalSizeSchema.safeParse(size).success)
          return failed("Invalid terminal size.", "invalid_params");
        return ok({ terminal: item.update(size) });
      },
      async close(id) {
        const error = failure("close");
        if (error) return error;
        if (!find(id)) return missing();
        shells.delete(id);
        notify(id);
        return ok({});
      },
    };
  };
  return Object.assign(source, {
    fail(action: keyof TerminalPort | "detach", error: Failure) {
      failures.set(action, error);
    },
    change(id: string, patch: Partial<Terminal>) {
      shells.get(id)?.update(patch);
    },
  });
}
