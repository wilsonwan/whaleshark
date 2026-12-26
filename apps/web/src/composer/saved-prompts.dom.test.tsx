import { act, screen, within } from "@testing-library/react";
import { maxSavedSettingValueBytes, promptSettingName } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { ownKept } from "../saved-settings";
import { agentWith, allCapabilities, openSession, startApp } from "../test/agents";
import { session } from "../test/sessions";
import { nameFor, savedPrompts, savePrompt } from "./saved-prompts";

const agents = [agentWith("sample-ready", allCapabilities)];
const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const names = () =>
  within(screen.getByRole("list", { name: "Saved prompts" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

async function start() {
  const app = startApp({ sessions: [session("a")], agents });
  await openSession();
  return app;
}

async function choose(user: ReturnType<typeof startApp>["user"], name: string) {
  await user.click(screen.getByRole("button", { name: "Add to the message" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

test("the text in the box becomes a prompt, and a chosen prompt stands in the box to be changed", async () => {
  const { user, source } = await start();
  await user.type(field(), "Look for mistakes in the changes. Name each");
  await choose(user, "Saved prompts");
  await user.click(await screen.findByRole("button", { name: "Save the text in the box" }));
  const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  expect(name.value).toBe("Look for mistakes in the changes");
  await user.keyboard("Review{Enter}");
  expect(names()).toEqual(["ReviewLook for mistakes in the changes. Name each"]);
  await user.keyboard("{Escape}");
  await user.clear(field());
  await user.type(field(), "First");

  await choose(user, "Saved prompts");
  await user.click(await screen.findByRole("button", { name: /^Review/ }));
  expect(field().value).toBe("First\nLook for mistakes in the changes. Name each");
  expect(document.activeElement).toBe(field());
  expect(source.send).not.toHaveBeenCalled();
});

test.each(["Save", "Cancel"])(
  "%s returns focus to the message that offered the prompt",
  async (action) => {
    const { user, source } = await start();
    act(
      () => void source.write("a", { id: "m", kind: "user", text: "Write a test\nfirst", time: 1 }),
    );
    const previous = savedPrompts();
    const opener = await screen.findByRole("button", { name: "Save as prompt" });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Save as prompt" });
    await user.click(within(dialog).getByRole("button", { name: action }));
    expect(document.activeElement === opener).toBe(true);
    expect(savedPrompts()).toMatchObject(
      action === "Cancel" ? previous : [{ name: "Write a test", text: "Write a test\nfirst" }],
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test("a prompt is changed and removed in the list, and Undo stands in its place", async () => {
  for (const name of ["Beta", "alpha", "Gamma"]) savePrompt({ name, text: name + " text" });
  const { user } = await start();
  await choose(user, "Saved prompts");
  await screen.findByRole("list", { name: "Saved prompts" });
  expect(names()).toEqual(["alphaalpha text", "BetaBeta text", "GammaGamma text"]);
  await user.click(screen.getByRole("button", { name: "Remove Beta" }));
  expect(names()).toEqual(["alphaalpha text", "Removed·Undo", "GammaGamma text"]);
  expect(savedPrompts().map(({ name }) => name)).toEqual(["alpha", "Gamma"]);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(names()).toEqual(["alphaalpha text", "BetaBeta text", "GammaGamma text"]);
  await user.click(screen.getByRole("button", { name: "Change alpha" }));
  const text = screen.getByRole("textbox", { name: "Text" });
  await user.clear(text);
  await user.type(text, "Another");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(names()[0]).toBe("alphaAnother");
});

test("changes of two devices to different prompts both stay, and one from elsewhere shows at once", async () => {
  savePrompt({ name: "Here", text: "From here" });
  const { user } = await start();
  await choose(user, "Saved prompts");
  await screen.findByRole("list", { name: "Saved prompts" });
  const stamp = { at: Date.now(), count: 0, by: "bbbbbbbbbbbb-1" };
  act(() => {
    ownKept.write(promptSettingName("other"), { name: "There", text: "From there" }, stamp);
  });
  expect(names()).toEqual(["HereFrom here", "ThereFrom there"]);
  act(() => {
    ownKept.write(promptSettingName("newer"), { somethingElse: 1 }, stamp);
  });
  expect(names()).toHaveLength(2);
});

test("a key, a text that is too long and one without room are refused with the reason", () => {
  const key = "ghp_" + "a1B2".repeat(9);
  expect(savePrompt({ name: "Key", text: `Use ${key} now` })).toMatch(/key/);
  const long = "x".repeat(maxSavedSettingValueBytes);
  expect(savePrompt({ name: "Long", text: long })).toBe(
    "This text is too long for a saved prompt.",
  );
  const most = long.slice(100);
  let last: string | null = null;
  for (let i = 0; last === null && i < 20; i++) last = savePrompt({ name: `P${i}`, text: most });
  expect(last).toBe("There is no room for more saved prompts. Remove one first.");
  expect(savedPrompts()).toHaveLength(16);
  expect(savePrompt({ name: "P0 again", text: most }, savedPrompts()[0]!.id)).toBeNull();
});

test("the menu writes the sign that lists files or skills", async () => {
  const { user, source } = await start();
  const reply = { ok: true as const, value: { paths: ["src/plan.md"], complete: true } };
  vi.spyOn(source, "findFiles").mockResolvedValue(reply);
  await user.type(field(), "Read");
  await choose(user, "A file from the folder");
  await user.click(await screen.findByRole("option", { name: /plan.md/ }));
  expect(field().value).toBe("Read @src/plan.md ");
  await choose(user, "Skills");
  expect(field().value).toBe("Read @src/plan.md /");
  expect(document.activeElement).toBe(field());
  expect(await screen.findByRole("listbox")).toBeTruthy();
});

test("a name to begin with is the first sentence, cut at a word", () => {
  expect(nameFor("\n Write a test\nfirst")).toBe("Write a test");
  expect(nameFor("Look for mistakes. Then stop.")).toBe("Look for mistakes");
  expect(nameFor("Look for mistakes in the changes and write them down")).toBe(
    "Look for mistakes in the changes and",
  );
  expect(nameFor("Read v1.2 of it")).toBe("Read v1.2 of it");
  expect(nameFor("x".repeat(90))).toBe("x".repeat(40));
});
