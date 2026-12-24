import { DevicePictures } from "@whaleshark/protocol";
import type { DevicePort } from "./source";

const waitMs = 15_000;

/** The screen as a file, sharper than the video. Rejects when the device gives none. */
export function photograph(port: DevicePort, device: string, name: string): Promise<File> {
  return new Promise((resolve, reject) => {
    const pictures = new DevicePictures();
    let received = 0;
    const end = (result: File | undefined) => {
      clearTimeout(timer);
      shown.close();
      if (result) resolve(result);
      else reject(new Error("The device gave no picture"));
    };
    const timer = setTimeout(() => end(undefined), waitMs);
    const shown = port.show(device, "still", (message) => {
      if (message === null || "ended" in message) return end(undefined);
      received += message.length;
      shown.answer({ type: "confirm", received });
      try {
        const whole = pictures.receive(message);
        if (whole && "bytes" in whole)
          end(new File([Uint8Array.from(whole.bytes)], name, { type: "image/png" }));
      } catch {
        end(undefined);
      }
    });
    void shown.reply.then((outcome) => {
      if (!outcome.ok) end(undefined);
    });
  });
}
