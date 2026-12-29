import { plainText } from "../git";
import type { Failure } from "../sessions";

export const failureText = (failure: Failure) =>
  failure.code === "not_found" ? "This file no longer exists." : plainText(failure.message);
