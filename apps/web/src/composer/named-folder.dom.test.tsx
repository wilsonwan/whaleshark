import { act, screen, waitFor, within } from "@testing-library/react";
import { maxMessageLength } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { agentWith, openSession } from "../test/agents";
import { createMockSource, folder, newSessionView, renderApp } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { project, session } from "../test/sessions";
import { sessionDraft } from "./drafts";
import { folderTooLongText } from "./named-folder";

beforeEach(useFastClock);

const folders = {
  home: "/home/sam",
  root: folder({
    code: folder({ p1: folder({ inside: folder() }) }),
    home: folder({
      sam: folder({ shop: folder(), "my shop": folder() }),
      dev: folder({
        ".whaleshark": folder({ worktrees: folder({ tree: folder({ "in tree": folder() }) }) }),
      }),
    }),
  }),
};

function start(options: Parameters<typeof createMockSource>[1] = {}, projects = [project("p1")]) {
  const branch = { branch: "work", state: "ready" } as const;
  const source = createMockSource(
    {
      projects,
      sessions: projects.length
        ? [
            session("a"),
            session("tree", { worktree: branch }),
            session("part", { parent: "tree", title: "Part" }),
          ]
        : [],
      folders,
    },
    options,
  );
  const add = vi.spyOn(source, "addProject");
  const upload = vi.spyOn(source, "upload");
  const app = renderApp({ source });
  const isOnlyText = () => {
    expect(add).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(source.getState()?.projects).toHaveLength(projects.length);
  };
  return { ...app, source, isOnlyText };
}

type User = ReturnType<typeof renderApp>["user"];

const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const entry = () => screen.findByRole("menuitem", { name: /^A folder on the computer/ });

async function openFolders(user: User) {
  await user.click(screen.getByRole("button", { name: "Add to the message" }));
  await user.click(await entry());
  const dialog = await screen.findByRole("dialog", { name: "Name a folder" });
  await waitFor(() => expect(within(dialog).getByRole("listbox").ariaBusy).not.toBe("true"));
  return within(dialog);
}

const take = (user: User) => user.click(screen.getByRole("button", { name: "Use this folder" }));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

test("a folder beside that of the session goes into the message, with spaces in quotes", async () => {
  const { user, isOnlyText } = start();
  await openSession();
  await user.click(screen.getByRole("button", { name: "Add to the message" }));
  const names = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
  expect(names[names.indexOf("A file from the folder") + 1]).toBe("A folder on the computer");
  await user.keyboard("{Escape}");

  const dialog = await openFolders(user);
  expect(await dialog.findByRole("listbox", { name: /^Folders in \/code\/p1 on/ })).toBeTruthy();
  expect(await dialog.findByRole("option", { name: "inside" })).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Home" }));
  await user.click(await dialog.findByRole("option", { name: "my shop" }));
  await take(user);
  await closed();
  expect(box().value).toBe('@"/home/sam/my shop" ');
  await waitFor(() => expect(document.activeElement).toBe(box()));
  expect(box().selectionStart).toBe(box().value.length);
  isOnlyText();
});

test("it takes the place of the selection, parted from the words around it", async () => {
  const { user, source } = start();
  await openSession();
  await user.type(box(), "Compare this with ours");
  act(() => box().setSelectionRange(8, 12));
  const dialog = await openFolders(user);
  await user.clear(dialog.getByLabelText("Folder"));
  await user.type(dialog.getByLabelText("Folder"), "~/shop");
  await take(user);
  await closed();
  expect(box().value).toBe("Compare @/home/sam/shop with ours");
  expect(box().selectionStart).toBe("Compare @/home/sam/shop ".length);
  expect(screen.queryByRole("listbox", { name: "Files" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(box()));
  await user.keyboard("and ");
  expect(sessionDraft(source, "a").read().text).toBe("Compare @/home/sam/shop and with ours");
  act(() => box().setSelectionRange(3, 3));
  await openFolders(user);
  await take(user);
  await closed();
  expect(box().value).toBe("Com @/code/p1 pare @/home/sam/shop and with ours");
});

test("a box that was never used gets it at the end", async () => {
  const { user, source } = start();
  act(() => sessionDraft(source, "a").update({ text: "Look at" }));
  await openSession();
  act(() => box().blur());
  await openFolders(user);
  await take(user);
  await closed();
  expect(box().value).toBe("Look at @/code/p1 ");
});

test("a folder that does not exist is refused with the reason, and Cancel changes nothing", async () => {
  const { user } = start();
  await openSession();
  await user.type(box(), "Look");
  const dialog = await openFolders(user);
  await user.type(dialog.getByLabelText("Folder"), "/home/sam/nowhere");
  await take(user);
  await waitFor(() => expect(dialog.getByRole("alert").textContent).toBeTruthy());
  expect(box().value).toBe("Look");
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await closed();
  expect(box().value).toBe("Look");
  await waitFor(() => expect(document.activeElement).toBe(box()));
});

test("a session in a worktree, and one that works in it, begin in the worktree", async () => {
  const { user } = start();
  await openSession("tree");
  const own = await openFolders(user);
  expect(own.getByRole("listbox", { name: /worktrees\/tree on/ })).toBeTruthy();
  await user.click(own.getByRole("button", { name: "Cancel" }));
  await closed();
  await openSession("part");
  const inherited = await openFolders(user);
  expect(inherited.getByRole("listbox", { name: /worktrees\/tree on/ })).toBeTruthy();
});

test("a worktree that is not known begins at home, never in the original folder", async () => {
  const { user, source } = start();
  source.worktreeDetails = () => new Promise(() => {});
  await openSession("tree");
  const dialog = await openFolders(user);
  expect(dialog.getByRole("listbox", { name: /^Folders in \/home\/sam on/ })).toBeTruthy();
});

test("a message that would be too long stays as it is", async () => {
  const { user, source } = start();
  const text = "a".repeat(maxMessageLength - 3);
  act(() => sessionDraft(source, "a").update({ text }));
  await openSession();
  await openFolders(user);
  await take(user);
  await closed();
  expect(box().value).toBe(text);
  expect(screen.getByText(folderTooLongText)).toBeTruthy();
});

test("New session begins in the chosen folder, also for an agent without files", async () => {
  const { user, isOnlyText } = start({ agents: [agentWith("sample-ready", { models: true })] });
  await waitFor(() => expect(newSessionView()).toBeTruthy());
  await openFolders(user);
  await take(user);
  await closed();
  expect(box().value).toBe("@/code/p1 ");
  isOnlyText();
});

test("New session without a folder begins at home", async () => {
  const { user, isOnlyText } = start({}, []);
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Folder" }).textContent).toBe("No folder"),
  );
  const dialog = await openFolders(user);
  await user.click(await dialog.findByRole("option", { name: "shop" }));
  await take(user);
  await closed();
  expect(box().value).toBe("@/home/sam/shop ");
  isOnlyText();
});
