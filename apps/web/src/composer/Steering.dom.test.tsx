import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import {
  agentWith,
  allCapabilities,
  deferred,
  failure,
  openSession,
  startApp,
} from "../test/agents";
import { needing, session } from "../test/sessions";
import { getDraft } from "./drafts";

const withSteer = agentWith("sample-ready", allCapabilities);
const withoutSteer = agentWith("sample-ready", { ...allCapabilities, steer: false });

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const button = (name: string) => screen.queryByRole("button", { name });

describe("sending while the agent works", () => {
  test.each([
    ["working", session("a", { state: "working" })],
    ["needing you", needing("a")],
  ])("Enter steers a running turn that can be steered, while %s", async (_state, running) => {
    const { user, source } = startApp({ sessions: [running], agents: [withSteer] });
    await openSession();
    await user.type(field(), "Left instead{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Left instead", "steer");
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
  });

  test("Enter queues while the agent cannot be steered", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withoutSteer],
    });
    await openSession();
    await user.type(field(), "Next{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Next", "queue");
  });

  test("Enter queues while the agents are not listed yet, and never steers", async () => {
    const { user, source } = startApp({ sessions: [session("a", { state: "working" })] });
    source.listAgents.mockReturnValue(new Promise(() => {}));
    await openSession();
    await user.type(field(), "Next{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Next", "queue");
  });

  test.each(["working", "done", "idle"] as const)(
    "Alt+Enter queues, in the state %s",
    async (state) => {
      const { user, source } = startApp({
        sessions: [session("a", { state })],
        agents: [withSteer],
      });
      await openSession();
      await user.type(field(), "Later{Alt>}{Enter}{/Alt}");
      expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Later", "queue");
      expect(field().value).toBe("");
    },
  );

  test("with no turn running, Enter starts one", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "done" })],
      agents: [withSteer],
    });
    await openSession();
    await user.type(field(), "Go{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Go", "start");
  });

  test("Shift+Enter starts a new line, and an empty field sends nothing", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    await openSession();
    await user.click(field());
    await user.keyboard("{Enter}{Alt>}{Enter}{/Alt}");
    await user.keyboard("a{Shift>}{Enter}{/Shift}b");
    expect(field().value).toBe("a\nb");
    expect(source.send).not.toHaveBeenCalled();
  });

  test("neither Enter nor Alt+Enter sends while an input method composes text", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    await openSession();
    await user.type(field(), "かな");
    fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, isComposing: true });
    fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, keyCode: 229 });
    expect(source.send).not.toHaveBeenCalled();
    expect(field().value).toBe("かな");
  });

  test("a key held down sends once, even when the failed message comes back into the field", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    source.send.mockResolvedValue(failure("The agent cannot take it."));
    await openSession();
    await user.type(field(), "Once{Enter}");
    expect(await screen.findByText("The agent cannot take it.")).toBeTruthy();
    expect(field().value).toBe("Once");
    fireEvent.keyDown(field(), { key: "Enter", repeat: true });
    fireEvent.keyDown(field(), { key: "Enter", altKey: true, repeat: true });
    expect(source.send).toHaveBeenCalledTimes(1);
  });

  test("a double click on the button sends once", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    await openSession();
    await user.type(field(), "Once");
    await user.dblClick(button("Steer")!);
    expect(source.send).toHaveBeenCalledTimes(1);
  });

  test("a failed send shows its message, and the text comes back into the empty field", async () => {
    const full = "The queue is full. Wait for a reply, or remove a queued message.";
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withoutSteer],
    });
    const reply = deferred<ReturnType<typeof failure>>();
    source.send.mockReturnValue(reply.promise);
    await openSession();
    await user.type(field(), "Too many{Enter}");
    expect(field().value).toBe("");
    await user.type(field(), "typed meanwhile");
    await act(async () => reply.resolve(failure(full)));
    expect(screen.getByText(full)).toBeTruthy();
    expect(field().value).toBe("typed meanwhile");
    expect(getDraft("a")).toBe("typed meanwhile");
  });

  test("a failed send returns its text to the empty field", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    source.send.mockResolvedValue(failure("The agent does not offer this."));
    await openSession();
    await user.type(field(), "Steer me{Enter}");
    await waitFor(() => expect(field().value).toBe("Steer me"));
    expect(screen.getByText("The agent does not offer this.")).toBeTruthy();
  });
});

describe("the send button", () => {
  test.each([
    ["Steer", withSteer, "working"],
    ["Queue", withoutSteer, "working"],
    ["Send", withSteer, "done"],
  ] as const)("is named %s as Enter would send", async (name, agent, state) => {
    const { user } = startApp({ sessions: [session("a", { state })], agents: [agent] });
    await openSession();
    expect(button(name)).toBeNull();
    await user.type(field(), "Hi");
    expect(button(name)).not.toBeNull();
    await user.hover(button(name)!);
    const tip = await screen.findByText("Enter", { selector: "kbd" });
    expect(tip.parentElement?.textContent).toBe(`${name}Enter`);
  });

  test("sits to the left of Stop while a turn runs, and each does its own thing", async () => {
    const { user, source } = startApp({
      sessions: [session("a", { state: "working" })],
      agents: [withSteer],
    });
    await openSession();
    expect(button("Stop")).not.toBeNull();
    expect(button("Steer")).toBeNull();
    await user.type(field(), "Hi");
    const steer = button("Steer")!;
    expect(steer.compareDocumentPosition(button("Stop")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await user.click(steer);
    expect(source.send).toHaveBeenCalledWith("a", "Hi", "steer");
    expect(button("Stop")).not.toBeNull();
  });
});
