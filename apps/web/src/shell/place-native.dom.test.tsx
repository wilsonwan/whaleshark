import { act, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockSource, renderApp, showView } from "../test/app";
import { approvalRequest } from "../test/requests";
import { needing, openItem, project, session, T0 } from "../test/sessions";
import { placeNative } from "./place-native";

test("a request that waits covers native contents until it is answered", async () => {
  const working = session("a", { state: "working" });
  const source = createMockSource(
    { projects: [project("p1")], sessions: [working], timelines: {} },
    { agent: { reply: () => [], followUp: () => [] } },
  );
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  const body = document.createElement("div");
  body.getBoundingClientRect = () => new DOMRect(0, 0, 350, 450);
  const place = vi.fn();
  const off = placeNative(body, place);
  const placed = { x: 0, y: 0, width: 350, height: 450 };
  try {
    expect(place).toHaveBeenLastCalledWith(placed);
    const request = approvalRequest();
    source.write("a", openItem(request));
    act(() => source.put({ sessions: [needing("a", "approval", T0, {}, request)] }));
    await waitFor(() => expect(place).toHaveBeenLastCalledWith(null));
    act(() => source.put({ sessions: [working] }));
    await waitFor(() => expect(place).toHaveBeenLastCalledWith(placed));
  } finally {
    off();
  }
});
