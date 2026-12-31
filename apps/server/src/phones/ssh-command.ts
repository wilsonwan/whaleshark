import { Duplex } from "node:stream";
import { methods, type ParsedParams, type Result } from "@whaleshark/protocol";
import type { ServerChannel } from "ssh2";
import { statusLine } from "../attach.ts";
import type { MemberDoors } from "../hub/member-door.ts";
import {
  hubAddressesLine,
  hubDevicesLine,
  hubSockets,
  hubTakeLine,
  linksSocketName,
  maxHubTakeBytes,
} from "../hub/program.ts";
import { parseInput } from "../hub/take-command.ts";
import type { OwnLine } from "./key-lines.ts";
import { firstObject } from "./pair-command.ts";

const startAttach = `sh -c 'p="\${XDG_DATA_HOME:-}"; case "$p" in /*) ;; *) p="$HOME/.local/share";; esac; d="$p/whaleshark/server/current"; if [ -x "$d/node" ]; then `;
const launch = '"$d/node" "$d/lib/main.js" attach';
const missing = 'else echo "WHALESHARK-ATTACH 1 not-installed";';
export const phoneAttach = `${startAttach}exec ${launch}; ${missing} fi'`;
export const desktopAttach = `${startAttach}${launch} --wait; code=$?; [ "$code" = 2 ] || exit "$code"; exec ${launch}; ${missing} cat >/dev/null; fi'`;

export interface SshHandlers {
  doors: MemberDoors;
  attach?: (stream: Duplex, id: string) => void;
  take?: (input: ParsedParams<"hub.take">) => Promise<Result<"hub.take">>;
}

type Run = (stream: Duplex) => void;

export function commandFor(
  handlers: SshHandlers,
  grant: OwnLine,
  command: string,
  allowed: () => boolean,
): Run | undefined {
  if (grant.kind === "phone") {
    const { attach } = handlers;
    if (!attach || (command !== phoneAttach && command !== desktopAttach)) return;
    return (stream) => {
      stream.write(statusLine({ kind: "ok" }));
      attach(stream, grant.id);
    };
  }
  if (grant.kind === "hub" && command === "hub-take")
    return (stream) => {
      void deliver(stream, grant.id, handlers.take, allowed).catch(() => stream.destroy());
    };
  const name =
    grant.kind === "hub"
      ? hubSockets.get(command)
      : grant.kind === "link" && command === "link"
        ? linksSocketName
        : undefined;
  if (!name) return;
  return (stream) => {
    const open = handlers.doors.get(name);
    const accept = open?.(grant.id);
    if (!accept) return void stream.end(hubTakeLine(open ? "gone" : "not-running"));
    stream.write(hubTakeLine("open"));
    accept(stream);
  };
}

async function deliver(
  stream: Duplex,
  member: string,
  take: SshHandlers["take"],
  allowed: () => boolean,
) {
  const input = parseInput(await firstObject(stream, maxHubTakeBytes));
  if (stream.destroyed) return;
  stream.resume();
  const params = methods["hub.take"].params.safeParse({ member, ...input });
  if (!params.success) return stream.end(hubTakeLine("invalid"));
  if (!allowed()) return stream.end(hubTakeLine("gone"));
  if (!take) return stream.end(hubTakeLine("not-running"));
  try {
    const { devices, addresses, state } = await take(params.data);
    if (stream.destroyed) return;
    if (devices) stream.write(hubDevicesLine(devices));
    if (addresses) stream.write(hubAddressesLine(addresses));
    stream.end(hubTakeLine(state));
  } catch {
    stream.end(hubTakeLine("invalid"));
  }
}

export function commandStream(channel: ServerChannel): Duplex {
  const stream = new Duplex({
    allowHalfOpen: true,
    read() {
      channel.resume();
    },
    write(chunk: Buffer, _encoding, done) {
      channel.write(chunk, done);
    },
    final(done) {
      channel.exit(0);
      channel.end(done);
    },
    destroy(error, done) {
      channel.close();
      done(error);
    },
  });
  stream.on("error", () => {});
  channel.on("error", () => stream.destroy());
  channel.once("close", () => stream.destroy());
  channel.once("end", () => stream.push(null));
  channel.on("data", (chunk: Buffer) => {
    if (!stream.push(chunk)) channel.pause();
  });
  return stream;
}
