import { screen, waitFor } from "@testing-library/react";
import { test, expect, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";
import { createMockSource } from "../sessions/mock";
import { noCapabilities, type Agent } from "../sessions/data";

test("searches, favorites and starts with the selected model, effort, speed and permissions", async () => {
  const agents: Agent[] = ["codex", "pi", "antigravity"].map((id) => ({
    id,
    name: id,
    state: "ready",
    version: null,
    message: null,
    modes: [
      { mode: "ask", enforcedBy: "agent" },
      { mode: "auto", enforcedBy: "agent" },
    ],
    capabilities: { ...noCapabilities, models: true },
  }));
  const model = {
    id: "large",
    name: "Large",
    description: null,
    isDefault: true,
    levels: [{ id: "high", name: "High" }],
  };
  const source = createMockSource(
    { projects: [project("p1", "alpha")], sessions: [] },
    {
      agents,
      models: {
        codex: [
          { ...model, fast: true },
          { ...model, id: "small", name: "Small", isDefault: false },
        ],
        pi: [model],
      },
    },
  );
  const start = vi.spyOn(source, "startSession");
  const { user } = renderApp({ source });
  const button = (name: string) => screen.getByRole("button", { name });
  await user.click(await screen.findByRole("button", { name: /Agent and model, codex Large/ }));
  expect(screen.getAllByRole("button", { name: /^(antigravity|codex|pi)$/ })).toEqual([
    button("antigravity"),
    button("codex"),
    button("pi"),
  ]);
  await user.click(button("Small"));
  expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
  await user.click(button("Large"));
  expect(button("Fast mode")).toBeTruthy();
  await user.type(screen.getByRole("searchbox"), "large");
  expect(screen.queryByRole("button", { name: "Small" })).toBeNull();
  await user.click(button("Favorite Large"));
  await user.click(button("pi"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull());
  await user.click(button("Favorite models"));
  await user.click(button("Large"));
  const effort = await screen.findByRole("slider", { name: "Effort" });
  effort.focus();
  await user.keyboard("{ArrowRight}");
  expect(effort.getAttribute("aria-valuetext")).toBe("High");
  await user.click(button("Fast mode"));
  await user.click(button("Permission mode"));
  await user.click(await screen.findByRole("button", { name: /Ask for everything/ }));
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(button("Send"));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      agent: "codex",
      model: "large",
      thinkingLevel: "high",
      fast: true,
      mode: "ask",
    }),
  );
});

test("Ultracode is a Claude Code session choice", async () => {
  const source = createMockSource(
    { projects: [project("p1", "alpha")], sessions: [] },
    {
      agents: [
        {
          id: "claudecode",
          name: "Claude Code",
          state: "ready",
          version: null,
          message: null,
          modes: [{ mode: "ask", enforcedBy: "agent" }],
          capabilities: { ...noCapabilities, models: true },
        },
      ],
      models: {
        claudecode: [
          { id: "opus", name: "Opus", description: null, isDefault: true, levels: [], fast: true },
        ],
      },
    },
  );
  const start = vi.spyOn(source, "startSession");
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: /Agent and model, Claude Code/ }));
  const toggle = await screen.findByRole("button", { name: "Ultracode" });
  expect(toggle.querySelector(".ultracode-shimmer")).toBeNull();
  await user.click(toggle);
  expect(toggle.querySelector(".ultracode-shimmer")).toBeTruthy();
  await user.click(await screen.findByRole("button", { name: "Fast mode" }));
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await user.keyboard("{Escape}");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Hello");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({ agent: "claudecode", ultracode: true, fast: true }),
  );
});
