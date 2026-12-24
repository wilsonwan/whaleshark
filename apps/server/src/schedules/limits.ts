import { MethodError } from "../method-error.ts";

export const runPlaces = 4;
export const latestStart = 12 * 3600_000;
export const onceRange = "60 seconds to 366 days ahead";

export class ScheduleLimitError extends MethodError {
  readonly limit: string;

  constructor(code: string, message: string, limit: string) {
    super(code, message);
    this.limit = limit;
  }
}
