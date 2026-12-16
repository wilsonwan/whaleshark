import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import * as overlays from "../shell/overlays";
import { registerMove } from "../worktrees/move-command";
import { createMockForgeSource } from "./mock-source";
import { writeActions } from "./navigation";
import { ForgeContext } from "./reads";
import type { Reply } from "./source";
import { projectWork } from "./work";
import { Writes } from "./Writes";
import { showEverythingInForge } from "../test/forge";

beforeEach(showEverythingInForge);

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const typeComment = (body: string) =>
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: body } });
async function setup() {
  const forge = createMockForgeSource("project");
  const result = await forge.pullRequest({ number: 100 });
  if (!result.ok) throw Error();
  const detail = result.value;
  const work = projectWork();
  const cancel = vi.fn();
  const reads = new Set([cancel]);
  const current = vi.fn(() => true);
  const accept = vi.fn();
  const reload = vi.fn();
  const access = {
    reads,
    current,
    work,
    forge,
    redirect: vi.fn(),
    unavailable: vi.fn(),
    view: {
      kind: "forge",
      machine: "local",
      project: "project",
      tab: "pullRequests",
      item: "100",
    } as const,
  };
  const page = (stale = false, target = detail) => (
    <ForgeContext.Provider value={access}>
      <Writes target={target} stale={stale} accept={accept} reload={reload} />
    </ForgeContext.Provider>
  );
  const { rerender, unmount } = render(page());
  await act(async () => {});
  const entry = Array.from(work.values())[0]!;
  const account = vi.spyOn(forge, "account");
  const read = vi.spyOn(forge, "pullRequest");
  const post = vi.spyOn(forge, "addComment");
  await press("Comment");
  typeComment("draft");
  return {
    entry,
    detail,
    forge,
    accept,
    reload,
    cancel,
    reads,
    current,
    read,
    account,
    post,
    unmount,
    refresh: (stale = false, target = detail) => rerender(page(stale, target)),
  };
}
test.each(["stale read", "failed account", "checking account", "blocked work", "pending"] as const)(
  "a %s disables existing forms and commands",
  async (mode) => {
    const { refresh, entry, account, detail, post, reload } = await setup();
    if (mode === "pending") entry.pending = Promise.resolve();
    if (mode === "blocked work") entry.stale = true;
    if (mode === "failed account") account.mockResolvedValueOnce(failed("unavailable"));
    if (mode === "checking account")
      account.mockReturnValueOnce(deferred<Outcome<Reply<"account">>>().promise);
    await act(async () =>
      refresh(mode === "stale read", mode.endsWith("account") ? { ...detail } : detail),
    );
    expect(button("Post comment").disabled).toBe(true);
    expect(writeActions()).toEqual({});
    fireEvent.keyDown(screen.getByLabelText("Comment"), { key: "Enter", ctrlKey: true });
    expect(post).not.toHaveBeenCalled();
    if (mode === "blocked work" || mode === "failed account") {
      await press("Load again");
      expect(reload).toHaveBeenCalledOnce();
    } else expect(screen.queryByText("Load again")).toBeNull();
  },
);
test.each([
  "inactive",
  "stale work",
  "busy",
  "unmounted",
  "replaced",
  "changed before inspection",
] as const)("an %s destination stops before account inspection", async (mode) => {
  const { entry, post, current, account, unmount, refresh } = await setup();
  const control = button("Post comment");
  await act(async () => {
    if (mode === "inactive") current.mockReturnValue(false);
    if (mode === "stale work") entry.stale = true;
    if (mode === "busy") entry.pending = Promise.resolve();
    fireEvent.click(control);
    if (mode === "unmounted") unmount();
    if (mode === "replaced") refresh(true);
    if (mode === "changed before inspection") current.mockReturnValue(false);
  });
  expect(post).not.toHaveBeenCalled();
  expect(account).not.toHaveBeenCalled();
  if (mode !== "busy") expect(entry.pending).toBeUndefined();
});
test.each([
  "stale",
  "inactive",
  "edited",
  "dismissed",
  "another target",
  "unmounted",
  "blocked",
] as const)("no dispatch when %s during item inspection", async (mode) => {
  const { entry, post, current, read, detail, refresh, unmount } = await setup();
  const held = deferred<Outcome<Reply<"pullRequest">>>();
  read.mockReturnValueOnce(held.promise);
  await press("Post comment");
  expect(read).toHaveBeenCalledOnce();
  if (mode === "stale") refresh(true);
  if (mode === "inactive") current.mockReturnValue(false);
  if (mode === "edited") typeComment("next");
  if (mode === "dismissed") await press("Cancel");
  if (mode === "another target") await act(async () => refresh(false, { ...detail }));
  if (mode === "unmounted") unmount();
  if (mode === "blocked") entry.stale = true;
  await act(async () => held.resolve(ok(detail)));
  expect(post).not.toHaveBeenCalled();
});
test.each([
  "changed terms",
  "confirmed",
  "uncertain",
  "conflict",
  "success",
  "permission",
] as const)("dependent reads are cancelled at the right time for %s", async (mode) => {
  const { detail, read, post, cancel, accept, reads, entry } = await setup();
  const held = deferred<Outcome<Reply<"pullRequest">>>();
  const follow = mode === "success" || mode === "conflict";
  if (mode === "changed terms")
    read.mockResolvedValueOnce(
      ok({ ...detail, pullRequest: { ...detail.pullRequest, locked: true } }),
    );
  if (follow) read.mockResolvedValueOnce(ok(detail)).mockReturnValueOnce(held.promise);
  if (mode === "confirmed")
    post.mockResolvedValueOnce(failed("GitHub accepted the request. Load again.", "forge_failed"));
  if (mode === "uncertain") post.mockResolvedValueOnce(failed("timeout", "uncertain"));
  if (mode === "conflict") post.mockResolvedValueOnce(failed("stale", "forge_conflict"));
  if (mode === "permission") post.mockResolvedValueOnce(failed("denied", "forge_no_permission"));
  await press("Post comment");
  expect(cancel).toHaveBeenCalledTimes(mode === "permission" ? 0 : 1);
  expect(post).toHaveBeenCalledTimes(mode === "changed terms" ? 0 : 1);
  expect(read).toHaveBeenCalledTimes(follow ? 2 : 1);
  expect(!!entry.stale).toBe(mode === "uncertain" || mode === "confirmed");
  expect(entry.drafts.has("pullComment")).toBe(mode !== "confirmed");
  if (follow) {
    const later = vi.fn();
    reads.add(later);
    expect(accept).not.toHaveBeenCalled();
    await act(async () => held.resolve(ok(detail)));
    expect(later).toHaveBeenCalledOnce();
  }
  expect(accept).toHaveBeenCalledTimes(follow || mode === "changed terms" ? 1 : 0);
});
test.each(["move", "palette", "dialog", "repeat", "composition", "plain", "other key"] as const)(
  "the %s shortcut guard prevents form submission",
  async (mode) => {
    const { post } = await setup();
    const overlay = vi.spyOn(overlays, "overlayOpen").mockReturnValue(mode === "palette");
    const close = registerMove(mode === "move", () => false);
    const popup = document.createElement("div");
    if (mode === "dialog") {
      popup.setAttribute("role", "dialog");
      document.body.append(popup);
    }
    try {
      const options = {
        key: mode === "other key" ? "a" : "Enter",
        repeat: mode === "repeat",
        isComposing: mode === "composition",
        ctrlKey: mode !== "plain",
      };
      await act(async () => {
        expect(fireEvent.keyDown(screen.getByLabelText("Comment"), options)).toBe(
          !options.repeat && !options.isComposing,
        );
      });
      expect(post).not.toHaveBeenCalled();
    } finally {
      popup.remove();
      close();
      overlay.mockRestore();
    }
  },
);
test("a question rejects held Enter and composition and Escape never confirms it", async () => {
  const { forge } = await setup();
  const close = vi.spyOn(forge, "setPullRequestState");
  await press("Close");
  for (const key of [{ repeat: true }, { isComposing: true }]) {
    expect(fireEvent.keyDown(button("Confirm"), { key: "Enter", ...key })).toBe(false);
    expect(fireEvent.keyDown(button("Confirm"), { key: "Tab", ...key })).toBe(true);
  }
  await act(async () => {
    fireEvent.keyDown(button("Confirm"), { key: "Escape" });
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(close).not.toHaveBeenCalled();
});
test.each(["different work", "different view", "new edit"] as const)(
  "a delayed failure cannot reach %s",
  async (mode) => {
    const { post, current, unmount, entry, cancel, read } = await setup();
    const held = deferred<Outcome<Reply<"addComment">>>();
    post.mockReturnValueOnce(held.promise);
    await press("Post comment");
    if (mode === "different work") unmount();
    if (mode === "different view") current.mockReturnValue(false);
    if (mode === "new edit") typeComment("another draft");
    await act(async () => held.resolve(failed("old refusal", "forge_no_permission")));
    expect(entry.notice).toBeUndefined();
    expect(!!entry.stale).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  },
);
test("a newer draft never inherits the previous version's follow-up failure", async () => {
  const { post, read, detail, entry } = await setup();
  const held = deferred<Outcome<Reply<"pullRequest">>>();
  read.mockResolvedValueOnce(ok(detail)).mockReturnValueOnce(held.promise);
  await press("Post comment");
  typeComment("new work");
  await act(async () => held.resolve(failed("old read")));
  expect(entry.notice).toBeUndefined();
  expect(entry.drafts.get("pullComment")?.draft.body).toBe("new work");
  expect(post).toHaveBeenCalledOnce();
});
test("a changed login during dispatch keeps the new account's own work and notices", async () => {
  const { account, post, refresh, detail, entry } = await setup();
  const held = deferred<Outcome<Reply<"addComment">>>();
  post.mockReturnValueOnce(held.promise);
  await press("Post comment");
  account.mockResolvedValueOnce(ok({ state: "signed-in", login: "beck" }));
  await act(async () => refresh(false, { ...detail }));
  await press("Comment");
  typeComment("beck's draft");
  await act(async () => held.resolve(failed("old account", "forge_conflict")));
  expect(entry.notice).toBeUndefined();
  expect(entry.drafts.get("pullComment")?.conflict).toBeFalsy();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Comment").value).toBe("beck's draft");
  expect(button("Post comment").disabled).toBe(false);
});
