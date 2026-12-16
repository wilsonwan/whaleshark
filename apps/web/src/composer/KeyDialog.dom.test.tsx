import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { failed } from "../sessions/project-actions";
import { openSession, startApp } from "../test/agents";
import { newSessionView, renderApp } from "../test/app";
import { project, session } from "../test/sessions";

const key = "sk-or-v1-" + "0123456789abcdef".repeat(3) + "WXYZ";
const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const dialog = () => screen.findByRole("dialog", { name: "That looks like a key" });

function paste(text: string) {
  return fireEvent.paste(field(), {
    clipboardData: { files: [], getData: (type: string) => (type === "text/plain" ? text : "") },
  });
}

async function start() {
  const app = startApp({ sessions: [session("a")] });
  await openSession();
  fireEvent.change(field(), { target: { value: "use  now" } });
  field().setSelectionRange(4, 4);
  return app;
}

test("storing the key saves it as a project secret and puts $NAME where the paste went", async () => {
  const { source, user } = await start();
  const store = vi.spyOn(source, "setProjectSecret");
  expect(paste(`  ${key}\n`)).toBe(false);
  const shown = await dialog();
  expect(within(shown).getByLabelText("Key").textContent).toBe("sk-or-••••••••WXYZ");
  expect(shown.textContent).not.toContain(key.slice(6, -4));
  const name = within(shown).getByLabelText("Variable name");
  expect(name).toHaveProperty("value", "OPENROUTER_API_KEY");
  await user.click(within(shown).getByRole("button", { name: "Store as variable" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(store).toHaveBeenCalledExactlyOnceWith("p1", "OPENROUTER_API_KEY", key);
  expect(field().value).toBe("use $OPENROUTER_API_KEY now");
  expect(field().selectionStart).toBe("use $OPENROUTER_API_KEY".length);
});

test("an edited name is checked and used, and a name the project has says it will be replaced", async () => {
  const { source, user } = await start();
  await act(() => source.setProjectVariables("p1", [{ name: "MY_KEY", value: "old" }]));
  const store = vi.spyOn(source, "setProjectSecret");
  paste(key);
  const shown = await dialog();
  const name = within(shown).getByLabelText("Variable name");
  await user.clear(name);
  await user.type(name, "1BAD");
  expect(shown.textContent).toContain("A name starts with a letter or _");
  expect(within(shown).getByRole("button", { name: "Store as variable" })).toHaveProperty(
    "disabled",
    true,
  );
  await user.clear(name);
  await user.type(name, "MY_KEY");
  expect(shown.textContent).toContain("MY_KEY is already set. Its saved value will be replaced.");
  await user.type(name, "{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(store).toHaveBeenCalledExactlyOnceWith("p1", "MY_KEY", key);
  expect(field().value).toBe("use $MY_KEY now");
});

test("paste as is puts the text in unchanged", async () => {
  const { source, user } = await start();
  const store = vi.spyOn(source, "setProjectSecret");
  paste(` ${key}`);
  await user.click(within(await dialog()).getByRole("button", { name: "Paste as is" }));
  expect(field().value).toBe(`use  ${key} now`);
  expect(store).not.toHaveBeenCalled();
});

test("a failure stays in the dialog and inserts nothing", async () => {
  const { source, user } = await start();
  vi.spyOn(source, "setProjectSecret").mockResolvedValue(failed("The server refused it."));
  paste(key);
  const shown = await dialog();
  await user.click(within(shown).getByRole("button", { name: "Store as variable" }));
  expect((await within(shown).findByRole("alert")).textContent).toBe("The server refused it.");
  expect(screen.getByRole("dialog")).toBe(shown);
  expect(field().value).toBe("use  now");
});

test("a paste that is more than one key, or no key, pastes as usual", async () => {
  await start();
  for (const text of [`${key}\n${key}`, `export KEY=${key}`, "hello world"]) {
    expect(paste(text)).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  }
});

test("in a new-session draft the key goes to the project picked for it", async () => {
  const source = createMockSource(
    { projects: [project("p2", "beta")], sessions: [] },
    { agent: { reply: () => [], followUp: () => [] } },
  );
  const { user } = renderApp({ source });
  const store = vi.spyOn(source, "setProjectSecret");
  await waitFor(() => expect(newSessionView()).toBeTruthy());
  paste(key);
  await user.click(within(await dialog()).getByRole("button", { name: "Store as variable" }));
  await waitFor(() => expect(field().value).toBe("$OPENROUTER_API_KEY"));
  expect(store).toHaveBeenCalledExactlyOnceWith("p2", "OPENROUTER_API_KEY", key);
});
