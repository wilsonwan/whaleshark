import { request as http } from "node:http";
import { request as https } from "node:https";

export interface Receiver {
  address: string;
  key: string | undefined;
}

export type Signal = "traces" | "logs";

/** The statuses after which OTLP lets a sender send the same again. */
const passing = new Set([429, 502, 503, 504]);
const replyMs = 10_000;

/** Its message is for people, and never has the address, the key or words of the receiver. */
export class SendFailure extends Error {
  readonly passing: boolean;
  constructor(message: string, passing: boolean) {
    super(message);
    this.passing = passing;
  }
}

function refused(status: number, signal: Signal, withKey: boolean): SendFailure {
  const text =
    status >= 300 && status < 400
      ? "The receiver redirected the request."
      : status === 401 || status === 403
        ? withKey
          ? "The receiver refused the key."
          : "The receiver wants a key."
        : status === 404
          ? `The receiver has nothing at /v1/${signal}.`
          : `The receiver answered HTTP ${status}.`;
  return new SendFailure(text, passing.has(status));
}

/** Sends one OTLP message as JSON. Rejects with a `SendFailure`. */
export function post(
  { address, key }: Receiver,
  signal: Signal,
  body: string,
  stop?: AbortSignal,
): Promise<void> {
  const url = new URL(`${address.replace(/\/+$/, "")}/v1/${signal}`);
  const late = AbortSignal.timeout(replyMs);
  const send = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const request = send(
      url,
      {
        method: "POST",
        agent: false,
        signal: stop ? AbortSignal.any([stop, late]) : late,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          ...(key && { authorization: `Bearer ${key}` }),
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        response.on("error", () => {});
        response.destroy();
        if (status >= 200 && status < 300) resolve();
        else reject(refused(status, signal, key !== undefined));
      },
    );
    request.on("error", () =>
      reject(
        new SendFailure(
          late.aborted
            ? "The receiver did not answer in time."
            : "The receiver could not be reached.",
          true,
        ),
      ),
    );
    request.end(body);
  });
}
