import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { agentWith, allCapabilities, failure, openSession, startApp } from "../test/agents";
import { pickerName } from "../test/composer-picker";
import { needing, session } from "../test/sessions";

const title = "Compact the conversation";

function start(
  fields: Parameters<typeof session>[1] = { state: "done" },
  capabilities: Partial<typeof allCapabilities> = {},
) {
  return startApp({
    sessions: [session("a", fields)],
    agents: [agentWith("sample-ready", { ...allCapabilities, ...capabilities })],
  });
}

async function paletteTitles(user: ReturnType<typeof startApp>["user"]) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
  const titles = within(dialog)
    .getAllByRole("option")
    .map((option) => option.textContent);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return titles;
}

async function opened(user: ReturnType<typeof startApp>["user"]) {
  await openSession();
  await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(pickerName()).toContain("Large model"));
  return paletteTitles(user);
}

describe("the Compact the conversation command", () => {
  test("is not in the palette with no session open", async () => {
    const { user } = start();
    expect(await paletteTitles(user)).not.toContain(title);
  });

  test.each(["done", "stopped", "error"] as const)(
    "is in the palette for the open session in the state %s",
    async (state) => {
      const { user } = start({ state });
      expect(await opened(user)).toContain(title);
    },
  );

  test.each(["working", "idle"] as const)(
    "is not in the palette for the state %s",
    async (state) => {
      const { user } = start({ state });
      expect(await opened(user)).not.toContain(title);
    },
  );

  test("is not in the palette while the agent needs you", async () => {
    const { user } = startApp({
      sessions: [needing("a")],
      agents: [agentWith("sample-ready", allCapabilities)],
    });
    expect(await opened(user)).not.toContain(title);
  });

  test("is not in the palette while the agent cannot compact", async () => {
    const { user } = start({ state: "done" }, { compact: false });
    expect(await opened(user)).not.toContain(title);
  });

  test("follows the session's state as it changes", async () => {
    const { user, source } = start({ state: "done" });
    expect(await opened(user)).toContain(title);
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(await paletteTitles(user)).not.toContain(title);
    act(() => source.put({ sessions: [session("a", { state: "stopped" })] }));
    expect(await paletteTitles(user)).toContain(title);
  });

  test("starts a compaction of the open session", async () => {
    const { user, source } = start();
    await opened(user);
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await user.click(await within(dialog).findByRole("option", { name: title }));
    await waitFor(() => expect(source.compact).toHaveBeenCalledExactlyOnceWith("a"));
  });

  test("shows a failure on the composer's failure line", async () => {
    const { user, source } = start();
    source.compact.mockResolvedValueOnce(failure("The agent cannot compact now."));
    await opened(user);
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await user.click(await within(dialog).findByRole("option", { name: title }));
    expect(await screen.findByText("The agent cannot compact now.")).toBeTruthy();
  });
});
