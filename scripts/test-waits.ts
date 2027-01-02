import type { vi } from "vite-plus/test";

/** In milliseconds. Vitest and Testing Library give up after one second, which a busy runner can use up. */
export const waitTimeout = 5_000;

type WaitFor = typeof vi.waitFor;

/** A `vi.waitFor` that waits for `waitTimeout` when the test names no time of its own. */
export function patient(waitFor: WaitFor): WaitFor {
  return (callback, options) =>
    waitFor(
      callback,
      typeof options === "number"
        ? options
        : { ...options, timeout: options?.timeout ?? waitTimeout },
    );
}
