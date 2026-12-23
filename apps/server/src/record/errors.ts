import { sqliteResultCode } from "../database.ts";
import { isSystemError } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import { errorCode } from "@whaleshark/protocol";
import { known, type Attributes, type ErrorType } from "./attributes.ts";
import { otherError } from "./genai.ts";

/** What an error is called in the record. Its message never gets there. */
export function errorType(error: unknown): ErrorType {
  if (error instanceof MethodError) return known("error.type", error.code) ?? otherError;
  if (sqliteResultCode(error) !== undefined) return "sqlite_error";
  if (isSystemError(error)) return known("error.type", error.code) ?? otherError;
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  return otherError;
}

/** How work ended that threw an error. Work that was called off did not fail. */
export function endingOf(error: unknown): Attributes {
  const calledOff =
    error instanceof MethodError
      ? error.code === errorCode.superseded
      : error instanceof Error && error.name === "AbortError";
  return calledOff ? { "whaleshark.outcome": "cancelled" } : { "error.type": errorType(error) };
}
