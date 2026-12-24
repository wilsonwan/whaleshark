import { maxDevicePictureBytes } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import type { DevicePlatform, Video, VideoSink } from "./platform.ts";
import type { ScreenSize } from "./scrcpy-stream.ts";

const everyMs = 1_000;
const pngStart = Buffer.from("89504e470d0a1a0a", "hex");

function pngSize(image: Buffer): ScreenSize {
  if (image.length < 24 || !image.subarray(0, 8).equals(pngStart))
    throw new Error("The device sent no image");
  return { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
}

/** Shows a screen as whole images, one a second while it changes. */
export function stillVideo(
  platform: Pick<DevicePlatform, "picture">,
  device: string,
  sink: VideoSink,
  clock: SessionClock,
): Video {
  let last: Buffer | undefined;
  let isStopped = false;
  let timer: unknown;

  const show = async () => {
    const image = Buffer.from(await platform.picture(device));
    if (isStopped) return;
    const size = pngSize(image);
    if (image.length > maxDevicePictureBytes) throw new Error("The image is too large");
    if (last?.equals(image)) return;
    last = image;
    sink.size(size);
    sink.picture({ isFull: true, isImage: true, time: clock.now() >>> 0, bytes: image });
  };
  const next = () => {
    void show()
      .catch((error: unknown) => {
        if (isStopped) return;
        isStopped = true;
        sink.ended((error as Error).message);
      })
      .then(() => {
        if (!isStopped) timer = clock.setTimeout(next, everyMs);
      });
  };
  queueMicrotask(next);
  return {
    renew: () => (last = undefined),
    stop: () => {
      isStopped = true;
      clock.clearTimeout(timer);
    },
  };
}
