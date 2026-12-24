import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { PassThrough } from "node:stream";
import { findProgram } from "../terminals/launch.ts";
import { placeProgram, readProgram } from "./files.ts";
import { follow, lockProcess, nodeArgs, type Launcher } from "./launch.ts";
import {
  controlFrame,
  Frames,
  maxOrderBytes,
  tries,
  type Answer,
  type Order,
  type Proof,
} from "./program/wire.ts";

/**
 * The real program as a plain child process, with every limit but those of a service manager. A
 * computer that runs tests may have none.
 */
export function plainLauncher(
  files: () => ReadonlyMap<string, string> = () => readProgram(),
  node = process.execPath,
  said: (text: string) => void = () => {},
): Launcher & { pids: number[] } {
  const pids: number[] = [];
  return {
    pids,
    problem: () => undefined,
    start() {
      const folder = placeProgram(files());
      const child = spawn(node, nodeArgs(node, folder.program), {
        cwd: folder.empty,
        env: {},
        stdio: ["pipe", "pipe", "pipe"],
      });
      child.stderr.on("data", (chunk: Buffer) => said(chunk.toString("utf8")));
      return {
        ...follow(child, () => rmSync(folder.path, { recursive: true, force: true })),
        async check(pid) {
          if (pid !== child.pid) throw new Error("The process is not the guest program");
          pids.push(pid);
        },
        lock: (pid) => lockProcess(findProgram("prlimit", process.env.PATH) ?? "prlimit", pid),
        kill: () => void child.kill("SIGKILL"),
      };
    },
  };
}

export const refusedProof = Object.fromEntries(
  tries.map((name) => [name, "ERR_ACCESS_DENIED"]),
) as Proof;

/** A program that a test plays itself: it hears each order and answers what the test wants. */
export class PlayedProgram {
  readonly orders: Order[] = [];
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly data: { connection: number; bytes: Buffer }[] = [];
  killed = false;
  #end: (words: string) => void = () => {};
  readonly ended = new Promise<string>((resolve) => (this.#end = resolve));

  constructor(play: (order: Order, program: PlayedProgram) => void, reads = true) {
    const frames = new Frames(
      {
        control: (message) => {
          this.orders.push(message as Order);
          play(message as Order, this);
        },
        data: (connection, bytes) => this.data.push({ connection, bytes: Buffer.from(bytes) }),
      },
      maxOrderBytes,
    );
    if (reads) this.stdin.on("data", (chunk: Buffer) => frames.feed(chunk));
  }

  say(answer: Answer): void {
    this.stdout.write(controlFrame(answer));
  }

  end(words = ""): void {
    this.#end(words);
  }

  orderOf<K extends Order["kind"]>(kind: K): Extract<Order, { kind: K }>[] {
    return this.orders.filter((order) => order.kind === kind) as Extract<Order, { kind: K }>[];
  }
}

/** Answers as the real program does until it serves, and to a ping and a stop after that. */
export function playWell(order: Order, program: PlayedProgram): void {
  if (order.kind === "prove") program.say({ kind: "proof", proof: refusedProof });
  else if (order.kind === "begin") program.say({ kind: "up" });
  else if (order.kind === "ping") program.say({ kind: "pong", n: order.n });
  else if (order.kind === "stop") program.say({ kind: "stopped", link: order.link });
}

export interface PlayedLauncher extends Launcher {
  programs: PlayedProgram[];
  missing: string | undefined;
}

export function playedLauncher(
  play: (order: Order, program: PlayedProgram) => void = playWell,
  {
    reads = true,
    lock = async () => {},
    check = async () => {},
  }: {
    reads?: boolean;
    lock?: () => Promise<void>;
    check?: () => Promise<void>;
  } = {},
): PlayedLauncher {
  const launcher: PlayedLauncher = {
    programs: [],
    missing: undefined,
    problem: () => launcher.missing,
    start() {
      const program = new PlayedProgram(play, reads);
      launcher.programs.push(program);
      program.say({ kind: "ready", pid: 4242 });
      return {
        stdin: program.stdin,
        stdout: program.stdout,
        ended: program.ended,
        check,
        lock,
        kill() {
          program.killed = true;
          program.end();
        },
      };
    },
  };
  return launcher;
}
