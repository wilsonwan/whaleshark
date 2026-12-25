import { Duplex } from "node:stream";
import type { ForwardEndpoint, ForwardRequest } from "@whaleshark/protocol";
import type { Refusal } from "../forward-socket.ts";

const largestRead = 16 * 1024;

/** The end of a stream that this server itself asked for, as Node's own streams have it. */
function duplexOf(endpoint: ForwardEndpoint, over: () => void): Duplex {
  let isReading = false;
  const duplex = new Duplex({
    read() {
      if (isReading) return;
      isReading = true;
      endpoint.read(Math.min(endpoint.readSize, largestRead), (data) => {
        isReading = false;
        duplex.push(data && Buffer.from(data));
      });
    },
    write(chunk: Buffer, _encoding, done) {
      endpoint.write(chunk, () => done());
    },
    final(done) {
      endpoint.end(() => done());
    },
    destroy(_error, done) {
      endpoint.destroy();
      over();
      done(null);
    },
  });
  duplex.on("error", () => {});
  return duplex;
}

/** Asks the hub's own desk for a stream to the SSH server of a computer. */
export function openLead(
  connect: (request: ForwardRequest) => void,
  signal: AbortSignal,
): Promise<Duplex | Refusal> {
  return new Promise((resolve) => {
    const over = new AbortController();
    const end = () => over.abort();
    let duplex: Duplex | undefined;
    const cut = () => {
      if (duplex) duplex.destroy();
      else {
        end();
        resolve("connect_failed");
      }
    };
    signal.addEventListener("abort", cut, { once: true });
    over.signal.addEventListener("abort", () => signal.removeEventListener("abort", cut), {
      once: true,
    });
    connect({
      signal: over.signal,
      accept: (endpoint) => {
        if (over.signal.aborted) return endpoint.destroy();
        duplex = duplexOf(endpoint, end);
        resolve(duplex);
      },
      refuse: (code) => {
        end();
        resolve(code);
      },
      reset: cut,
    });
  });
}
