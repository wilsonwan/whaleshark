import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { LineReader } from "../hub/mcp-requests.ts";
import type { DesktopHost } from "./desktop-host.ts";
import { agentPicture } from "./jpeg.ts";
import { desktopPhoto } from "./rfb.ts";
import { DeviceRefused } from "./platform.ts";

const reply = z.object({
  ok: z.boolean(),
  result: z
    .object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
      structuredContent: z
        .object({
          windows: z
            .array(z.object({ pid: z.number().nullable().optional(), window_id: z.number() }))
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

/** Text of the usual size on a desktop of 1080p can still be read. */
export const desktopPictureLength = 1440;

export class DesktopDriver {
  readonly #rfb: string;
  #scale?: { width: number; height: number; x: number; y: number };
  readonly #root: string;
  readonly #path: string;
  readonly #env: NodeJS.ProcessEnv;
  #child?: ChildProcess;
  #closed = false;

  constructor(host: Pick<DesktopHost, "socket" | "env">) {
    this.#rfb = host.socket;
    this.#root = dirname(host.socket);
    this.#path = join(this.#root, "cua.sock");
    this.#env = {
      ...host.env,
      CUA_DRIVER_RS_HOME: join(this.#root, "cua"),
      CUA_DRIVER_RS_UPDATE_CHECK: "0",
      DO_NOT_TRACK: "1",
      CUA_TELEMETRY_ENABLED: "false",
    };
  }

  async ready(program: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.#closed) throw new DeviceRefused("The desktop stopped.");
    if (!this.#child) {
      rmSync(this.#path, { force: true });
      const child = spawn(
        program,
        ["serve", "--embedded", "--no-overlay", "--socket", this.#path],
        { cwd: this.#root, env: this.#env, stdio: "ignore" },
      );
      this.#child = child;
      const gone = () => {
        if (this.#child === child) this.#child = undefined;
      };
      child.once("error", gone);
      child.once("exit", gone);
    }
    const child = this.#child;
    for (let i = 0; i < 200 && this.#child === child && !this.#closed; i++) {
      if (existsSync(this.#path)) return;
      await delay(25, undefined, { signal });
    }
    if (this.#child === child) child.kill("SIGKILL");
    throw new DeviceRefused("cua-driver did not start on the desktop.");
  }

  async close() {
    this.#closed = true;
    const child = this.#child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.kill("SIGKILL");
    });
  }

  async picture(signal: AbortSignal) {
    const photo = await desktopPhoto(this.#rfb, signal);
    const picture = agentPicture(photo, desktopPictureLength);
    const { width, height } = picture;
    this.#scale = {
      width,
      height,
      x: (photo.width - 1) / Math.max(1, width - 1),
      y: (photo.height - 1) / Math.max(1, height - 1),
    };
    return picture;
  }

  #coordinates(input: Record<string, unknown>) {
    const args = { ...input };
    for (const prefix of ["", "from_", "to_"]) {
      for (const axis of ["x", "y"] as const) {
        const key = prefix + axis;
        const point = args[key];
        if (typeof point !== "number") continue;
        const scale = this.#scale;
        if (!scale || point >= (axis === "x" ? scale.width : scale.height))
          throw new DeviceRefused("Use a point inside the latest desktop_look picture.");
        args[key] = Math.round(point * scale[axis]);
      }
    }
    return args;
  }

  async call(name: string, input: Record<string, unknown>, signal: AbortSignal) {
    const args = this.#coordinates(input);
    signal.throwIfAborted();
    if (this.#closed || !this.#child)
      throw new DeviceRefused("The desktop driver stopped. Try again.");
    const socket = connect({
      path: this.#path,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    const reader = new LineReader(512 * 1024);
    try {
      socket.write(JSON.stringify({ method: "call", name, args }) + "\n");
      for await (const chunk of socket) {
        const lines = reader.push(chunk as Buffer);
        if (!lines) throw new DeviceRefused("The desktop reply was too large.");
        if (!lines.length) continue;
        const { ok, result } = reply.parse(JSON.parse(lines[0]!.toString()));
        if (!ok || !result) break;
        const text = result.content
          .map((item) => item.text)
          .filter(Boolean)
          .join("\n");
        return {
          text,
          failed: result.isError,
          windows: result.structuredContent?.windows,
        };
      }
    } finally {
      socket.destroy();
    }
    throw new DeviceRefused("cua-driver did not answer.");
  }
}
