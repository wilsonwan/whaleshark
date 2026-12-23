export const questionTimeoutMs = 600_000;
/** After the request line the helper sends only this byte, and only if its own deadline expires. */
export const questionExpired = Buffer.from([0x04]);

/** What `ssh` runs the helper with to be led to a computer. A question is a single argument. */
export const leadArguments = ["lead", "stream"] as const;

export const pipePrefix = "\\\\.\\pipe\\whaleshark-askpass-";

export function isAskpassPipe(path: string) {
  return path.startsWith(pipePrefix) && /^[a-f0-9]{32}$/.test(path.slice(pipePrefix.length));
}
