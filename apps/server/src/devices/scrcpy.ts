import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Socket } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { AdbRefused, type Adb } from "./adb.ts";
import { ControlLine } from "./control-line.ts";
import type { Video, VideoQuality, VideoSink } from "./platform.ts";
import { ScrcpyStream, type ScreenSize } from "./scrcpy-stream.ts";
import { videoProgram } from "./video-program.ts";

const settings: Record<VideoQuality, { size: number; bitsPerSecond: number; pictures: number }> = {
  high: { size: 1280, bitsPerSecond: 4_000_000, pictures: 60 },
  low: { size: 1024, bitsPerSecond: 1_000_000, pictures: 30 },
};
const connectMs = 15_000;
const betweenTriesMs = 40;
const maxPrintedBytes = 2048;

/** scrcpy deletes its file as it starts, so every run gets one of its own. */
const pathFor = (run: string) => `/data/local/tmp/whaleshark-${run}.jar`;

const common = {
  log_level: "warn",
  audio: false,
  clipboard_autosync: false,
  tunnel_forward: true,
  send_dummy_byte: false,
  send_device_meta: false,
};

function commandWith(run: string, own: Record<string, string | number | boolean>): string {
  const options = { scid: run, ...common, ...own };
  const words = Object.entries(options).map(([name, value]) => `${name}=${value}`);
  return [
    `CLASSPATH=${pathFor(run)}`,
    "app_process / com.genymobile.scrcpy.Server",
    videoProgram.version,
    ...words,
    "2>&1",
  ].join(" ");
}

export function startCommand(run: string, quality: VideoQuality, isPhone: boolean): string {
  const { size, bitsPerSecond, pictures } = settings[quality];
  return commandWith(run, {
    power_on: !isPhone,
    video_codec: "h264",
    max_size: size,
    video_bit_rate: bitsPerSecond,
    max_fps: pictures,
  });
}

/**
 * Holds the screen sideways, and lets the device decide again the second time. The sensor of an
 * emulator always says upright, and undoes scrcpy's own way to turn.
 */
export const turnCommand = [
  'if [ "$(settings get system accelerometer_rotation)$(settings get system user_rotation)" = 01 ]',
  "then settings put system user_rotation 0; settings put system accelerometer_rotation 1",
  "else settings put system accelerometer_rotation 0; settings put system user_rotation 1",
  "fi",
].join("; ");

/** What went wrong in our words, as the device's own words may hold what is on its screen. */
export function problemOf(printed: string): string {
  if (!printed.includes("ERROR:")) return "The video of the device ended";
  return /encoder|codec/i.test(printed)
    ? "The device could not encode its screen"
    : "The program on the device failed";
}

const newRun = () => randomInt(0x7fff_ffff).toString(16).padStart(8, "0");

/** Nothing listens on the device until the program is up. */
async function connectTo(
  adb: Pick<Adb, "device">,
  serial: string,
  run: string,
  isDone: () => boolean,
): Promise<Socket> {
  const until = performance.now() + connectMs;
  for (;;) {
    try {
      return await adb.device(serial, `localabstract:scrcpy_${run}`);
    } catch (error) {
      if (isDone() || performance.now() > until) throw error;
      await wait(betweenTriesMs);
    }
  }
}

/** Pastes a text into the field that has the focus. */
export async function scrcpyPaste(
  adb: Pick<Adb, "device" | "push" | "run">,
  program: string,
  serial: string,
  text: string,
  prepareField: () => Promise<void>,
): Promise<void> {
  const run = newRun();
  const bytes = readFileSync(program);
  let process: Socket | undefined;
  let control: Socket | undefined;
  try {
    await adb.push(serial, bytes, pathFor(run));
    const own = { video: false, power_on: false };
    const server = await adb.device(serial, `exec:${commandWith(run, own)}`);
    process = server;
    server.resume();
    const socket = await connectTo(adb, serial, run, () => server.destroyed);
    control = socket;
    const line = new ControlLine((bytes) => socket.write(bytes));
    socket.on("data", (bytes: Buffer) => line.receive(bytes));
    await prepareField();
    const isPasted = await line.paste(text);
    await line.close();
    if (!isPasted) throw new AdbRefused("The device did not take the text");
  } finally {
    control?.destroy();
    process?.destroy();
    await adb.run(serial, `rm -f ${pathFor(run)}`);
  }
}

export interface ScrcpyVideoOptions {
  adb: Pick<Adb, "device" | "push" | "run">;
  /** The file of scrcpy's server. */
  program: string;
  serial: string;
  quality: VideoQuality;
  sink: VideoSink;
  /** A real phone, which stays off while somebody only looks. */
  isPhone: boolean;
  turn: () => Promise<unknown>;
}

/** Runs scrcpy's server on the device, and passes on the video that it sends. */
export function scrcpyVideo(options: ScrcpyVideoOptions): Video {
  const { adb, program, serial, quality, sink, isPhone, turn } = options;
  const run = newRun();
  const sockets = new Set<Socket>();
  let size: ScreenSize | undefined;
  const stream = new ScrcpyStream({
    size: (next) => {
      size = next;
      sink.size(next);
    },
    picture: (picture) => sink.picture(picture),
  });
  let control: ControlLine | undefined;
  let isDone = false;
  let printed = "";

  const stop = () => {
    isDone = true;
    const end = () => {
      for (const socket of sockets) socket.destroy();
    };
    if (control) void control.close().then(end);
    else end();
  };
  const end = (problem: string) => {
    if (isDone) return;
    stop();
    sink.ended(problem);
  };
  const keep = (socket: Socket) => {
    if (isDone) socket.destroy();
    sockets.add(socket);
    return socket;
  };
  const problem = () => problemOf(printed);

  const connect = async () => keep(await connectTo(adb, serial, run, () => isDone));

  async function start() {
    await adb.push(serial, readFileSync(program), pathFor(run));
    if (isDone) return;
    const process = keep(await adb.device(serial, `exec:${startCommand(run, quality, isPhone)}`));
    process.on("data", (bytes: Buffer) => {
      printed = (printed + bytes.toString("utf8")).slice(-maxPrintedBytes);
    });
    process.once("close", () => end(problem()));
    const video = await connect();
    video.once("close", () => end(problem()));
    const socket = await connect();
    socket.once("close", () => end(problem()));
    const line = new ControlLine((bytes) => socket.write(bytes));
    socket.on("data", (bytes: Buffer) => line.receive(bytes));
    control = line;
    video.on("data", (bytes: Buffer) => {
      if (isDone) return;
      try {
        stream.push(bytes);
      } catch (error) {
        end((error as Error).message);
      }
    });
  }
  start().catch((error: unknown) => end((error as Error).message));

  return {
    stop,
    renew: () => control?.renew(),
    act: (input) => {
      if (input.type === "rotate") turn().catch(() => {});
      else if (size) control?.act(input, size);
    },
  };
}
