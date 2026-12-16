import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { project, session } from "../test/sessions";

test("projects of the same name on two connections are told apart by connection", async () => {
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Build box")]);
  const store = createMachinesStore(machines.part);
  const part = () =>
    createMockSource({ projects: [project("p1", "shop")], sessions: [session("s1")] });
  const merged = mergedSource(store, part);
  const stop = store.start();
  const { user, unmount } = renderApp({ source: merged.root });
  try {
    await waitFor(() => expect(merged.root.getState()?.projects).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: "Forge" }));
    await user.click(await screen.findByRole("combobox", { name: "Project" }));
    const names = (await screen.findAllByRole("option")).map((option) => option.textContent);
    expect(names).toEqual(["All projects", "shop · This computer", "shop · Build box"]);
  } finally {
    unmount();
    stop();
  }
});
