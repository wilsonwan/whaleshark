import { act, screen, waitFor } from "@testing-library/react";
import { errorCode } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { deferred, openSession, startApp } from "../test/agents";
import { currentView, getHistory } from "../test/app";
import { approvalRequest } from "../test/requests";
import { needing, openItem, session, T0 } from "../test/sessions";

const pill = () => screen.queryByRole("button", { name: /need.* you · Next$/ });
const allow = () => screen.getByRole("button", { name: "Allow" });
const allowed = () => screen.queryByRole("button", { name: "Allow" });
const box = () => screen.getByRole("textbox", { name: "Message" });

function start(...others: string[]) {
  const requests = new Map(["a", ...others].map((id) => [id, approvalRequest(`${id}-r`)]));
  return startApp({
    sessions: [...requests].map(([id, request], index) =>
      needing(id, "approval", T0 + index, {}, request),
    ),
    timelines: Object.fromEntries([...requests].map(([id, request]) => [id, [openItem(request)]])),
  });
}

test("an answer offers the next session that waits, and nothing opens by itself", async () => {
  const { user } = start("b", "c");
  await openSession("a");
  expect(pill()).toBeNull();
  await user.click(allow());
  await waitFor(() => expect(pill()?.textContent).toBe("2 more need you · Next"));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "a" });
  await user.click(pill()!);
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "b" });
  expect(pill()).toBeNull();
  await waitFor(() => expect(document.activeElement).toHaveProperty("dataset.requestCard"));
  await user.click(allow());
  await waitFor(() => expect(pill()?.textContent).toBe("1 more needs you · Next"));
});

test("it goes away when the person writes, and does not come back", async () => {
  const { user } = start("b");
  await openSession("a");
  await user.click(allow());
  await waitFor(() => expect(pill()).toBeTruthy());
  await user.type(box(), "x");
  expect(pill()).toBeNull();
  await user.clear(box());
  expect(pill()).toBeNull();
});

test("it goes away when nothing waits, and a later request does not bring it back", async () => {
  const { user, source } = start("b");
  await openSession("a");
  await user.click(allow());
  await waitFor(() => expect(pill()).toBeTruthy());
  act(() => source.put({ sessions: [session("b")] }));
  await waitFor(() => expect(pill()).toBeNull());
  act(() => source.put({ sessions: [needing("b")] }));
  expect(screen.getByRole("button", { name: "Next request" })).toBeTruthy();
  expect(pill()).toBeNull();
});

test("an answer that was not taken offers nothing", async () => {
  const { user, source } = start("b");
  vi.spyOn(source, "answer").mockResolvedValue({
    ok: false,
    failure: { code: errorCode.queueFull, message: "The queue is full." },
  });
  await openSession("a");
  await user.click(allow());
  await screen.findByText("The queue is full.");
  expect(pill()).toBeNull();
});

test("it goes away when the person leaves the session", async () => {
  const { user } = start("b", "c");
  await openSession("a");
  await user.click(allow());
  await waitFor(() => expect(pill()).toBeTruthy());
  await openSession("b");
  await openSession("a");
  expect(allowed()).toBeNull();
  expect(pill()).toBeNull();
});

test("an answer that is taken after the person left offers nothing later", async () => {
  const { user, source } = start("b", "c");
  const answer = source.answer.bind(source);
  const reply = deferred<void>();
  vi.spyOn(source, "answer").mockImplementation(async (...args) => {
    await reply.promise;
    return answer(...args);
  });
  await openSession("a");
  await user.click(allow());
  await openSession("b");
  await act(async () => reply.resolve());
  await openSession("a");
  await waitFor(() => expect(allowed()).toBeNull());
  expect(pill()).toBeNull();
});
