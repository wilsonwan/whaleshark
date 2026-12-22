import type { networkInterfaces } from "node:os";

interface Emitter<Name extends string> {
  on(name: Name, listener: () => void): unknown;
}

/** Checks the connections when the computer wakes and when a person comes back to the app. */
export function checkWhenBack(
  registry: { checkConnections(fresh: boolean): void },
  window: Emitter<"focus">,
  power: Emitter<"resume">,
): void {
  power.on("resume", () => registry.checkConnections(true));
  window.on("focus", () => registry.checkConnections(false));
}

/** The addresses other computers reach this one by. */
export function networkOf(interfaces: ReturnType<typeof networkInterfaces>): string {
  return Object.values(interfaces)
    .flatMap((addresses) => addresses ?? [])
    .filter(({ internal, address }) => !internal && !address.startsWith("fe80:"))
    .map(({ address }) => address)
    .sort()
    .join(" ");
}
