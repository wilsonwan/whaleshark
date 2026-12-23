import { callable } from "./callable";

/** The zoom of the desktop window, as a factor where 1 is no zoom. */
export interface DesktopZoom {
  get(): number;
  set(factor: number): void;
}

export function readZoom(value: unknown): DesktopZoom | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { get, set } = value as Record<string, unknown>;
  if (!callable(get) || !callable(set)) return undefined;
  return {
    get: () => {
      const factor: unknown = get();
      return typeof factor === "number" && factor > 0 ? factor : 1;
    },
    set: (factor) => void set(factor),
  };
}
