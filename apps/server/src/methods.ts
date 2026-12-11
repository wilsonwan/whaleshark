import type { MethodName, ParsedParams, Result } from "@whaleshark/protocol";

/** A handler for each method in the protocol's method table, given its parsed params. */
export type Handlers = {
  [M in MethodName]: (params: ParsedParams<M>) => Result<M> | Promise<Result<M>>;
};

export const handlers: Handlers = {
  ping: () => ({}),
};
