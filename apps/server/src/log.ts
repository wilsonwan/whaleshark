/** Writes one event to stderr, which the user service sends to the journal. */
export function log(message: string): void {
  process.stderr.write(`${message}\n`);
}

export { quote } from "@whaleshark/server-release";
