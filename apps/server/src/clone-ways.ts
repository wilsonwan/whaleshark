import { errorCode } from "@whaleshark/protocol";
import type { MethodError } from "./method-error.ts";

export interface CloneWay {
  /** What Git clones, and keeps as the address of `origin`. */
  url: string;
  /** Options for Git, before its own command, so that no file keeps them. */
  options: readonly string[];
}

export interface CloneWays {
  /** The ways to clone an address, to try in order. At least one. */
  of(url: string): Promise<CloneWay[]>;
  /** What to tell a person when every way was refused, if the host's own words are not enough. */
  refusal(url: string): Promise<MethodError | undefined>;
}

/** Clones every address as Git is set up. */
export const plainWays: CloneWays = {
  of: (url) => Promise.resolve([{ url, options: [] }]),
  refusal: () => Promise.resolve(undefined),
};

const refusals: ReadonlySet<string> = new Set([errorCode.authenticationFailed, errorCode.notFound]);

/** Whether the host was reached and did not give the repository. */
export const isRefusal = (error: MethodError) => refusals.has(error.code);

/** Whether another way may still work. */
export const mayGoAnotherWay = (error: MethodError) =>
  isRefusal(error) || error.code === errorCode.networkFailed;
