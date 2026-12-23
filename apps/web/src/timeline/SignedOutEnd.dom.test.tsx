import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { SourceProvider } from "../sessions";
import { sampleSetup } from "../test/agents";
import { agent, flush, liveSource, result } from "../test/server";
import { SendAgainProvider } from "./send-again";
import { SessionAgentProvider } from "./session-agent";
import { SignedOutEnd } from "./SignedOutEnd";

const error = "You are not signed in to Pi. Sign in to Pi, then send the message again.";
const words = "No API key found for the selected model.";
const pi = { ...agent("pi", "Pi"), setup: sampleSetup };
const button = (name: string) => screen.queryByRole("button", { name });

async function show(found: object, end = "e") {
  const { fake, source } = await liveSource();
  const send = vi.fn<() => Promise<string | null>>(async () => null);
  render(
    <SourceProvider source={source}>
      <SessionAgentProvider value={{ id: "pi", name: "Pi" }}>
        <SendAgainProvider value={{ end, project: "p", send }}>
          <SignedOutEnd id="e" error={error} words={words} />
        </SendAgainProvider>
      </SessionAgentProvider>
    </SourceProvider>,
  );
  if (end === "e") {
    await waitFor(() => expect(fake.waiting()).toContain("agents.list"));
    await act(async () => {
      fake.replyTo("agents.list", result({ agents: [found] }));
      await flush();
    });
  }
  return { fake, send, user: userEvent.setup() };
}

test("a signed-out agent has Sign in, Send again and its own words in closed details", async () => {
  const { fake, user, send } = await show({ ...pi, state: "signed-out", message: "Signed out" });
  expect(screen.getByText(error)).toBeTruthy();
  expect(screen.queryByText(words)).toBeNull();
  await user.click(button("Details")!);
  expect(screen.getByText(words)).toBeTruthy();
  send.mockResolvedValueOnce("Pi is not ready.");
  await user.click(button("Send again")!);
  expect(screen.getByRole("alert").textContent).toBe("Pi is not ready.");
  await user.click(button("Send again")!);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(send).toHaveBeenCalledTimes(2);
  await act(async () => fake.replyTo("agents.setupRuns", result({ runs: [] })));
  await user.click(button("Sign in to Pi")!);
  expect(await screen.findByRole("dialog", { name: "Sign in to Pi" })).toBeTruthy();
});

test("an agent whose sign-in is unknown keeps Sign in", async () => {
  await show({ ...pi, signInUnknown: true });
  expect(button("Sign in to Pi")).toBeTruthy();
});

test("a ready agent only sends again", async () => {
  await show(pi);
  expect(button("Sign in to Pi")).toBeNull();
  expect(button("Send again")).toBeTruthy();
});

test("without a sign-in in the app, the agent's settings are the way", async () => {
  await show({ ...pi, state: "signed-out", message: "Signed out", setup: undefined });
  expect(button("Open Pi in Settings")).toBeTruthy();
});

test("an end that the conversation went on from has no buttons", async () => {
  await show(pi, "later");
  expect(button("Send again")).toBeNull();
  expect(button("Details")).toBeTruthy();
});
