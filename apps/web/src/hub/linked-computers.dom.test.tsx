import { computerLinksFeature } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { hubFeatures } from "../test/hub";
import { openPage } from "../test/hub-app";

beforeEach(() => localStorage.clear());

const uses = "Its agents may use my other computers";
const takes = "Takes work from my other computers";

async function openLinks() {
  const opened = await openPage("hub", "Hub", ["Kiln", "Lamp", "Attic"]);
  const { user, page, computers, list } = opened;
  await user.click(page.getByRole("button", { name: "Choose Kiln" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  const group = within(await page.findByRole("region", { name: "Work on other computers" }));
  const row = (name: string) => within(group.getByRole("region", { name }));
  const control = (name: string, label: string) =>
    group.getByRole("switch", { name: `${name} ${label}` });
  const isOn = (name: string, label: string) =>
    control(name, label).getAttribute("aria-checked") === "true";
  const isDisabled = (name: string, label: string) =>
    control(name, label).getAttribute("aria-disabled") === "true";
  await waitFor(() => expect(isDisabled("Attic", takes)).toBe(false));
  const [kiln, lamp, attic] = computers;
  return {
    user,
    group,
    row,
    control,
    isOn,
    isDisabled,
    list,
    page,
    kiln: kiln!,
    lamp: lamp!,
    attic: attic!,
  };
}

test("shows both switches for each computer, the hub first and all off, and links on a press", async () => {
  const { user, group, row, control, isOn, lamp, attic, page } = await openLinks();
  const names = group.getAllByRole("heading", { level: 4 }).map((one) => one.textContent);
  expect(names).toEqual(["Kiln", "Attic", "Lamp"]);
  expect(group.getAllByRole("switch").map((one) => one.getAttribute("aria-checked"))).toEqual(
    Array.from({ length: 6 }, () => "false"),
  );
  await user.click(control("Lamp", uses));
  await user.click(control("Attic", takes));
  await waitFor(() => expect(lamp.links().to).toHaveLength(1));
  expect(isOn("Lamp", uses) && isOn("Attic", takes)).toBe(true);
  expect(attic.links().from).toHaveLength(1);
  expect(group.queryByText(/another device/)).toBeNull();
  expect(row("Lamp").queryByText(/Whoever controls the hub/)).toBeNull();
  await user.click(control("Kiln", uses));
  expect(
    await row("Kiln").findByText(
      "Whoever controls the hub can then start work on your other computers.",
    ),
  ).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Back to Hub" }));
  await user.click(page.getByRole("button", { name: "What the hub can see" }));
  expect(page.getByText(/^When your computers work for each other: which two/)).toBeTruthy();
});

test("asks before it links what another device switched on", async () => {
  const { user, group, row, control, isOn, lamp, attic } = await openLinks();
  await user.click(control("Lamp", uses));
  await act(async () => attic.tellLinks({ takes: true }));
  expect(isOn("Attic", takes)).toBe(true);
  expect(
    row("Attic").getByText(
      "Switched on from another device. This app does not link it before you say so.",
    ),
  ).toBeTruthy();
  expect(lamp.links().to).toEqual([]);
  await user.click(row("Attic").getByRole("button", { name: /^Use it in this app/ }));
  await waitFor(() => expect(lamp.links().to).toHaveLength(1));
  expect(group.queryByText(/another device/)).toBeNull();
});

test("a computer that is away can only be switched off", async () => {
  const { user, row, control, isOn, isDisabled, lamp, attic, list } = await openLinks();
  await user.click(control("Lamp", uses));
  await user.click(control("Attic", takes));
  await waitFor(() => expect(lamp.links().to).toHaveLength(1));
  await act(async () => {
    attic.disconnect();
    list();
  });
  expect(row("Attic").getByText("Not connected")).toBeTruthy();
  expect(isDisabled("Attic", uses)).toBe(true);
  expect(isOn("Attic", takes)).toBe(true);
  await user.click(control("Attic", takes));
  expect(isOn("Attic", takes)).toBe(false);
  expect(isDisabled("Attic", takes)).toBe(true);
  expect(row("Attic").getByText(/^Switched off\. It hears of this/)).toBeTruthy();
  await waitFor(() => expect(lamp.links().out).toEqual([attic.id]));
  expect(row("Lamp").queryByText(/Kept apart/)).toBeNull();
});

test("a server without the feature has no switches, and a closed one takes no work", async () => {
  const { row, isDisabled, attic, lamp, list } = await openLinks();
  await act(async () => {
    attic.connect(hubFeatures.filter((feature) => feature !== computerLinksFeature));
    list();
    lamp.tellLinks({ closed: "This computer cannot take work yet." });
  });
  expect(row("Attic").getByText("Its server is too old for this")).toBeTruthy();
  expect(row("Attic").queryAllByRole("switch")).toEqual([]);
  expect(isDisabled("Lamp", takes)).toBe(true);
  expect(isDisabled("Lamp", uses)).toBe(false);
  expect(row("Lamp").getByText("This computer cannot take work yet.")).toBeTruthy();
});

test("shows what went wrong under the computer to look at", async () => {
  const { user, row, control, lamp, attic } = await openLinks();
  const admit = attic.answers["computerLinks.admit"]!;
  attic.answers["computerLinks.admit"] = () => ({
    state: "failed",
    message: "No SSH server is running on Attic.",
    command: "sudo systemctl enable --now ssh",
  });
  await user.click(control("Lamp", uses));
  await user.click(control("Attic", takes));
  expect(await row("Attic").findByText("No SSH server is running on Attic.")).toBeTruthy();
  expect(row("Attic").getByText("sudo systemctl enable --now ssh")).toBeTruthy();
  attic.answers["computerLinks.admit"] = admit;
  await user.click(row("Attic").getByRole("button", { name: "Try again with Attic" }));
  await waitFor(() => expect(lamp.links().to).toHaveLength(1));
  expect(row("Attic").queryByText("No SSH server is running on Attic.")).toBeNull();

  await act(async () =>
    lamp.tellLinks({
      to: [
        { ...lamp.links().to[0]!, state: "unreachable", message: "Attic cannot be reached now." },
      ],
      problem: "An earlier key is still on this computer.",
    }),
  );
  expect(row("Lamp").getByText("Attic cannot be reached now.")).toBeTruthy();
  expect(row("Lamp").getByText("An earlier key is still on this computer.")).toBeTruthy();
});

test("a computer that shares its work or takes some has settings for that", async () => {
  const { user, row, control, lamp, attic } = await openLinks();
  expect(row("Lamp").getAllByRole("switch")).toHaveLength(2);
  expect(row("Lamp").queryByRole("combobox")).toBeNull();

  await user.click(control("Lamp", uses));
  await user.click(await row("Lamp").findByRole("switch", { name: "Lamp Share the work" }));
  await waitFor(() => expect(lamp.links().shares).toBe(true));

  await user.click(control("Attic", takes));
  await user.click(await row("Attic").findByRole("combobox", { name: "Attic Gets shared work" }));
  await user.click(await screen.findByRole("option", { name: "Less often" }));
  await waitFor(() => expect(attic.links().turn).toBe("less"));
  await user.click(row("Attic").getByRole("combobox", { name: "Attic Permissions of that work" }));
  await user.click(await screen.findByRole("option", { name: "At most: Accept edits" }));
  await waitFor(() => expect(attic.links().most).toBe("accept-edits"));

  const agents = within(row("Attic").getByRole("group", { name: "Attic: agents at once" }));
  await user.click(agents.getByRole("button", { name: /larger/ }));
  await waitFor(() => expect(attic.links().atOnce).toEqual({ chosen: 5, bySize: 4 }));
  await user.click(await agents.findByRole("button", { name: /reset/ }));
  await waitFor(() => expect(attic.links().atOnce).toEqual({ bySize: 4 }));
});

test("a computer whose server cannot choose has no settings for that", async () => {
  const { user, row, control, attic } = await openLinks();
  await act(async () => attic.tellLinks({ shares: undefined, turn: undefined, atOnce: undefined }));
  await user.click(control("Attic", takes));
  await waitFor(() => expect(attic.links().takes).toBe(true));
  expect(row("Attic").queryByRole("combobox")).toBeNull();
});

test("copy a size limit once, leaving an offline computer alone and allowing a later individual change", async () => {
  const { user, group, row, kiln, lamp, attic, list } = await openLinks();
  await act(async () => {
    kiln.tellLinks({ takes: true, atOnce: { bySize: 4 } });
    lamp.tellLinks({ takes: true, atOnce: { bySize: 4, chosen: 7 } });
    attic.tellLinks({ takes: true, atOnce: { bySize: 2 } });
    attic.disconnect();
    list();
  });
  const compare = group.getByRole("button", { name: "Agents at once · Values differ" });
  await user.click(compare);
  const sheet = within(screen.getByRole("dialog", { name: "Agents at once" }));
  expect(sheet.getByText("Lamp · Chosen · 4 based on size")).toBeTruthy();
  expect(sheet.getByText("Kiln · Based on size")).toBeTruthy();
  expect(sheet.getByText(/Attic · Not connected/)).toBeTruthy();
  const requests = () => [kiln, lamp, attic].map((c) => c.of("computerLinks.switch"));
  expect(requests()).toEqual([[], [], []]);
  await user.click(sheet.getByRole("button", { name: "Use this on all connected computers · 4" }));
  await waitFor(() => expect(compare.textContent).toBe("4"));
  expect(requests()).toEqual([[], [{ hub: kiln.id, atOnce: 4 }], []]);
  expect(sheet.queryByRole("button", { name: /Use this/ })).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(compare));
  await act(async () => {
    attic.connect();
    list();
  });
  await waitFor(() => expect(compare.textContent).toBe("Values differ"));
  expect(attic.links().atOnce).toEqual({ bySize: 2 });
  const agents = within(row("Lamp").getByRole("group", { name: "Lamp: agents at once" }));
  await user.click(agents.getByRole("button", { name: /larger/ }));
  expect(requests()).toEqual([
    [],
    [
      { hub: kiln.id, atOnce: 4 },
      { hub: kiln.id, atOnce: 5 },
    ],
    [],
  ]);
});

test("sharing and preference copy only their own field and follow live eligibility", async () => {
  const { user, group, kiln, lamp, attic } = await openLinks();
  await act(async () => {
    kiln.tellLinks({ uses: true, shares: true, turn: "never" });
    lamp.tellLinks({ uses: true, shares: false, turn: "less" });
    attic.tellLinks({ uses: true, shares: undefined });
  });
  await user.click(group.getByRole("button", { name: "Share the work · Values differ" }));
  expect(screen.getByText(/Attic · Server too old/)).toBeTruthy();
  const pick = (value: string) =>
    user.click(
      screen.getByRole("button", { name: `Use this on all connected computers · ${value}` }),
    );
  await pick("On");
  await user.keyboard("{Escape}");
  await user.click(group.getByRole("button", { name: "Gets shared work · Values differ" }));
  await pick("Less often");
  expect(kiln.of("computerLinks.switch")).toEqual([{ hub: kiln.id, turn: "less" }]);
  expect(lamp.of("computerLinks.switch")).toEqual([{ hub: kiln.id, shares: true }]);
  expect(attic.of("computerLinks.switch")).toEqual([]);
  expect(group.getByRole("button", { name: "Agents at once · 4" })).toBeTruthy();
});

test("a refusal or lost reply keeps the other change, and retry sends only the remaining preference", async () => {
  const { user, group, kiln, lamp, attic } = await openLinks();
  await act(async () => {
    kiln.tellLinks({ takes: true, turn: "prefer" });
    lamp.tellLinks({ takes: true, turn: "normal", most: "ask" });
    attic.tellLinks({ takes: true, turn: "less" });
  });
  await user.click(group.getByRole("button", { name: "Gets shared work · Values differ" }));
  const answer = lamp.server.request.bind(lamp.server);
  const failures: Awaited<ReturnType<typeof answer>>[] = [
    { outcome: "error", code: "failed", message: "Busy." },
    { outcome: "failure", reason: "timeout" },
  ];
  const request = vi.spyOn(lamp.server, "request");
  // Lamp also gets the saved choice of the hub's computer, early or late.
  request.mockImplementation((method, params, options) => {
    const failure = method === "computerLinks.switch" ? failures.shift() : undefined;
    return failure ? Promise.resolve(failure) : answer(method, params, options);
  });
  const choose = () =>
    user.click(
      screen.getByRole("button", { name: "Use this on all connected computers · Prefer" }),
    );
  await choose();
  expect(await screen.findByText(/Lamp · Refused · Busy/)).toBeTruthy();
  expect(attic.links().turn).toBe("prefer");
  await choose();
  expect(await screen.findByText(/Lamp · Save unconfirmed/)).toBeTruthy();
  await choose();
  expect(lamp.links().turn).toBe("prefer");
  expect(lamp.links().most).toBe("ask");
  const switches = request.mock.calls.filter(([method]) => method === "computerLinks.switch");
  expect(switches.map(([method, params]) => [method, params])).toEqual(
    Array.from({ length: 3 }, () => ["computerLinks.switch", { hub: kiln.id, turn: "prefer" }]),
  );
  expect(attic.of("computerLinks.switch")).toEqual([{ hub: kiln.id, turn: "prefer" }]);
  expect(kiln.of("computerLinks.switch")).toEqual([]);
});
