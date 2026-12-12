import type { LinkBuffers } from "./relay-buffers.ts";

const decoder = new TextDecoder("utf-8", { fatal: true });

function eventData(frame: Buffer) {
  const text = decoder.decode(frame);
  const lines: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/u)) {
    if (line === "data") lines.push("");
    else if (line.startsWith("data:")) lines.push(line.slice(line[5] === " " ? 6 : 5));
  }
  return lines.join("\n");
}

export async function readFrames(
  input: AsyncIterable<Buffer>,
  buffers: LinkBuffers,
  events: boolean,
  receive: (bytes: Buffer) => boolean,
) {
  const partial = buffers.partial();
  let line = false;
  let cr = false;
  let complete = false;
  const deliver = () => {
    const data = eventData(partial.take());
    return data !== "" && receive(Buffer.from(data));
  };
  try {
    for await (const chunk of input) {
      if (!events) {
        partial.append(chunk);
        continue;
      }
      let from = 0;
      for (let i = 0; i < chunk.length; i++) {
        const byte = chunk[i];
        const previousCR: boolean = cr;
        if (cr) {
          cr = false;
          if (complete) {
            if (byte === 10) partial.append(chunk.subarray(from, i + 1));
            if (deliver()) return true;
            from = byte === 10 ? i + 1 : i;
            complete = false;
          }
          if (byte === 10) continue;
        }
        if (byte !== 10 && byte !== 13) {
          line = true;
          continue;
        }
        cr = byte === 13 && !previousCR;
        complete = !line;
        line = false;
        if (complete) {
          partial.append(chunk.subarray(from, i + 1));
          from = i + 1;
          if (!cr) {
            if (deliver()) return true;
            complete = false;
          }
        }
      }
      partial.append(chunk.subarray(from));
    }
    if (!events) return receive(partial.take());
    if (complete) return deliver();
    if (partial.take().length) throw new Error();
    return false;
  } finally {
    partial.take();
  }
}
