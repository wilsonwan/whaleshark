import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { type Params, type Result } from "@whaleshark/protocol";
import { SourceProvider } from "../sessions/data";
import { createServerSource } from "../sessions/server-source";
import { connectedState, fakeServer, onLocal, result } from "../test/server";
import { iconRefreshMs, iconReturnMs, maxIconRequests } from "./icon-store";
import { ProjectIcon } from "./ProjectIcon";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const features = ["project-icons"];
const svg = { version: "v1", type: "image/svg+xml", data: "PHN2Zy8+" };

async function start(projects = ["p1"], announced = features) {
  const fake = fakeServer({ state: "connecting", ...onLocal });
  const source = createServerSource(fake.server);
  const view = render(
    <SourceProvider source={source}>
      {projects.map((id) => (
        <ProjectIcon key={id} project={id} name={"Name " + id} />
      ))}
    </SourceProvider>,
  );
  async function connect(connection: number) {
    await act(async () => fake.setState(connectedState(connection, "0.0.0", announced)));
    await act(async () =>
      fake.replyTo(
        "directory.subscribe",
        result({ epoch: "e", seq: 1, reset: true, entities: [], complete: true }, connection),
      ),
    );
  }
  await connect(1);
  return {
    ...view,
    fake,
    connect,
    asked: () =>
      fake.requests
        .filter((request) => request.method === "projects.icon")
        .map((request) => request.params as Params<"projects.icon">),
    give: (icon: Result<"projects.icon">["icon"], connection = 1) =>
      act(async () => fake.replyTo("projects.icon", result({ icon }, connection))),
    shown: () =>
      [...view.container.querySelectorAll("[data-project-icon]")].map(
        (icon) => icon.getAttribute("src") ?? icon.getAttribute("data-letter"),
      ),
    pass: (time: number) => act(async () => vi.advanceTimersByTime(time)),
  };
}

test("a letter tile shows until the icon arrives, in a box of the same size", async () => {
  const { shown, give, container, asked } = await start();
  expect(shown()).toEqual(["N"]);
  const box = () =>
    [...container.firstElementChild!.classList].filter((name) => /^(size|shrink)-/.test(name));
  const before = box();
  expect(asked()[0]).toMatchObject({ project: "p1", types: expect.arrayContaining(["image/png"]) });
  await give(svg);
  expect(shown()).toEqual(["data:image/svg+xml;base64,PHN2Zy8+"]);
  expect(box()).toEqual(before);
  expect(container.querySelector("svg")).toBeNull();
});

test("an older server is never asked, and its projects keep their tiles", async () => {
  const { shown, asked } = await start(["p1"], []);
  expect(asked()).toEqual([]);
  expect(shown()).toEqual(["N"]);
});

test("no icon, an unknown type and an image that does not draw all show the tile", async () => {
  const { shown, give, container } = await start(["a", "b", "c"]);
  await give(null);
  await give({ ...svg, type: "text/html" });
  await give(svg);
  expect(shown()).toEqual(["N", "N", expect.stringContaining("data:image/svg")]);
  fireEvent.error(container.querySelector("img")!);
  expect(shown()).toEqual(["N", "N", "N"]);
});

test("a held icon is asked for again by version and stays while nothing changed", async () => {
  const { shown, give, asked, pass, connect, fake } = await start();
  await give(svg);
  const first = shown();
  await pass(iconRefreshMs);
  expect(asked()[0]?.version).toBe("v1");
  await give({ version: "v1", type: svg.type });
  expect(shown()).toEqual(first);

  act(() => void window.dispatchEvent(new Event("focus")));
  expect(asked()).toEqual([]);
  await pass(iconReturnMs);
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(asked()).toHaveLength(1);
  await give({ version: "v2", type: "image/png", data: "AAAA" });
  expect(shown()).toEqual(["data:image/png;base64,AAAA"]);

  await act(async () => fake.setState({ state: "not-running", connectedBefore: true, ...onLocal }));
  expect(shown()).toEqual(["data:image/png;base64,AAAA"]);
  await connect(2);
  expect(asked().at(-1)?.version).toBe("v2");
  await give(null, 2);
  expect(shown()).toEqual(["N"]);
});

test("a failed request keeps the icon and does not repeat at once", async () => {
  const { shown, give, asked, pass, fake } = await start();
  await give(svg);
  const first = shown();
  await pass(iconRefreshMs);
  await act(async () =>
    fake.replyTo("projects.icon", { outcome: "error", code: "timed_out", message: "" }),
  );
  expect(shown()).toEqual(first);
  expect(asked()).toEqual([]);
});

test("a few projects are asked about at a time, and hidden ones not again", async () => {
  const projects = Array.from({ length: maxIconRequests + 2 }, (_, index) => `p${index}`);
  const { asked, give, unmount, pass, fake } = await start(projects);
  expect(asked().map(({ project }) => project)).toEqual(projects.slice(0, maxIconRequests));
  await give(null);
  expect(asked()).toHaveLength(maxIconRequests);
  for (const _ of projects.slice(1)) await give(null);
  expect(asked()).toEqual([]);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  await pass(iconRefreshMs * 2);
  expect(fake.requests.some(({ method }) => method === "projects.icon")).toBe(false);
});
