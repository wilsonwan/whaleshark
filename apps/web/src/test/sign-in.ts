import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ForgeSignInChange } from "@whaleshark/protocol";
import { expect, vi } from "vite-plus/test";
import { ok, type ForgeSignInSource } from "../sessions";

export const waitingForCode: ForgeSignInChange = {
  state: "waiting",
  code: "1A2B-3C4D",
  link: "https://github.com/login/device",
};

/** A server that signs in to GitHub as the test tells it to. */
export function fakeSignIn() {
  const listeners = new Set<Parameters<ForgeSignInSource["subscribe"]>[0]>();
  const account = vi.fn<ForgeSignInSource["account"]>(async () =>
    ok({ state: "signed-in", login: "octocat" }),
  );
  const start = vi.fn<ForgeSignInSource["start"]>(async () => ok("run-1"));
  const stop = vi.fn<ForgeSignInSource["stop"]>(async () => ok(undefined));
  const emit = (change: ForgeSignInChange, run = "run-1") => {
    for (const listener of listeners) listener({ run, change });
  };
  return {
    account,
    start,
    stop,
    listeners,
    emit,
    tell: (change: ForgeSignInChange) => act(async () => emit(change)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } satisfies ForgeSignInSource & Record<string, unknown>;
}

/** Goes through the whole sign-in from the button in `region`. */
export async function signInFrom(region: () => HTMLElement, signIn: ReturnType<typeof fakeSignIn>) {
  const button = (name: string) =>
    within(screen.getByRole("dialog", { name: "Sign in to GitHub" })).getByRole("button", { name });
  const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
  await click(await waitFor(() => within(region()).getByRole("button", { name: "Sign in" })));
  await click(button("Get a code"));
  await signIn.tell({ state: "signed-in", login: "octocat", git: "set-up" });
  await click(button("Done"));
  expect(screen.queryByRole("dialog", { name: "Sign in to GitHub" })).toBeNull();
}
