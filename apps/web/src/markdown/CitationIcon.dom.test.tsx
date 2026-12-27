import { act, fireEvent, render, screen } from "@testing-library/react";
import { siNpm, siStackoverflow, siWikipedia } from "simple-icons";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { PicturesSession, ReplyText } from "../pictures";
import { SourceProvider } from "../sessions";
import { flush, liveSource, result } from "../test/server";
import { cachedIcons, CitationIcons } from "./CitationIcon";
import { Markdown } from "./Markdown";

test("a website keeps its globe until the image loads and on errors, mail needs no lookup", async () => {
  const read = vi.fn(async (host: string) =>
    host === "atlas.example" ? "data:image/png;base64,AA==" : null,
  );
  const lookup = cachedIcons(read);
  const draw = (streaming: boolean) => (
    <CitationIcons.Provider value={lookup}>
      <Markdown
        streaming={streaming}
        text="[Map](https://atlas.example/secret?q=1) [Again](http://atlas.example/) [Notes](https://notes.example) [Team](mailto:team@atlas.example)"
      />
    </CitationIcons.Provider>
  );
  const view = render(draw(true));
  expect(read).not.toHaveBeenCalled();
  await act(async () => view.rerender(draw(false)));
  expect(read.mock.calls).toEqual([["atlas.example"], ["notes.example"]]);
  const [map, again, notes, team] = screen.getAllByRole("link");
  expect(map!.querySelector(".lucide-globe")).not.toBeNull();
  expect(notes!.querySelector(".lucide-globe")).not.toBeNull();
  expect(team!.querySelector(".lucide-mail")).not.toBeNull();
  const image = map!.querySelector("img")!;
  const slot = image.parentElement;
  expect(image.style.visibility).toBe("hidden");
  fireEvent.load(image);
  expect(image.style.visibility).toBe("visible");
  expect(image.parentElement).toBe(slot);
  expect(map!.querySelector("svg")).toBeNull();
  fireEvent.error(again!.querySelector("img")!);
  expect(again!.querySelector("img")).toBeNull();
  expect(again!.querySelector(".lucide-globe")).not.toBeNull();
  await act(async () => view.rerender(draw(true)));
  await act(async () => view.rerender(draw(false)));
  expect(read).toHaveBeenCalledTimes(2);
});

test("scrolling away stops a preview but returning keeps the citation icon", async () => {
  type Notify = (entries: { isIntersecting: boolean }[]) => void;
  const observers = new Set<Notify>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly notify;
      constructor(notify: Notify) {
        this.notify = notify;
      }
      observe() {
        observers.add(this.notify);
      }
      disconnect() {
        observers.delete(this.notify);
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  const near = (isIntersecting: boolean) =>
    act(async () => {
      for (const notify of observers) notify([{ isIntersecting }]);
    });
  const { fake, source } = await liveSource();
  const read = vi.fn(async () => "data:image/png;base64,AA==");
  render(
    <SourceProvider source={source}>
      <PicturesSession.Provider value="s1">
        <CitationIcons.Provider value={read}>
          <ReplyText item="i1" text="[Map](https://atlas.example) ![Plan](plan.png)" />
        </CitationIcons.Provider>
      </PicturesSession.Provider>
    </SourceProvider>,
  );
  await near(true);
  fireEvent.load(screen.getByRole("link").querySelector("img")!);
  await near(false);
  await act(async () => {
    fake.replyTo(
      "images.read",
      result({ mediaType: "image/png", version: "1", size: 6, data: "AAAA", next: 3 }),
    );
    await flush();
  });
  expect(fake.waiting()).not.toContain("images.read");
  await near(true);
  expect(fake.waiting()).toContain("images.read");
  expect(read).toHaveBeenCalledOnce();
});

test("a long source list shares pending work and releases slots even on failure", async () => {
  const read = vi.fn(async () => {
    throw new Error("offline");
  });
  const lookup = cachedIcons(read);
  const first = lookup("0.example");
  expect(lookup("0.example")).toBe(first);
  const all = Array.from({ length: 8 }, (_, i) => lookup(i + ".example"));
  expect(read).toHaveBeenCalledTimes(4);
  expect(await Promise.all(all)).toEqual(Array(8).fill(null));
  expect(read).toHaveBeenCalledTimes(8);
  expect(await lookup("0.example")).toBeNull();
  expect(read).toHaveBeenCalledTimes(8);
});

test("GitHub links use the destination kind, including labelled links and deep links", async () => {
  const read = vi.fn(async () => null);
  const repo = "https://github.com/sample/harbor";
  const text = [
    `[Review](${repo}/pull/43/files#diff)`,
    `[Bug](${repo}/issues/42?filter=all#issuecomment-2)`,
    `${repo}/commit/abcdef123`,
    `${repo}/actions/runs/123/jobs/456`,
    `[Sources](${repo})`,
    "[Issue](https://github.com.example/sample/harbor/issues/42)",
  ].join(" ");
  await act(async () => {
    render(
      <CitationIcons.Provider value={read}>
        <Markdown text={text} />
      </CitationIcons.Provider>,
    );
  });
  const links = screen.getAllByRole("link");
  expect(links).toHaveLength(6);
  for (const [i, kind] of [
    "git-pull-request",
    "circle-dot",
    "git-commit-horizontal",
    "circle-play",
  ].entries()) {
    expect(links[i]!.querySelector(".lucide-" + kind)).not.toBeNull();
  }
  expect(links[4]!.querySelector("span[aria-hidden]")?.getAttribute("style")).toContain("mask");
  expect(links[5]!.querySelector(".lucide-globe")).not.toBeNull();
  expect(read.mock.calls).toEqual([["github.com.example"]]);
});

test("bundled citation marks need no lookup, even while streaming", async () => {
  const read = vi.fn(async () => null);
  const sites = [
    ["wikipedia.org", siWikipedia],
    ["ja.wikipedia.org", siWikipedia],
    ["zh-min-nan.m.wikipedia.org", siWikipedia],
    ["stackoverflow.com", siStackoverflow],
    ["es.stackoverflow.com", siStackoverflow],
    ["npmjs.com", siNpm],
    ["www.npmjs.com", siNpm],
  ] as const;
  const text = sites.map(([host]) => `[Source](https://${host}/article)`).join(" ");
  const draw = (streaming: boolean) => (
    <CitationIcons.Provider value={read}>
      <Markdown text={text} streaming={streaming} />
    </CitationIcons.Provider>
  );
  const view = render(draw(true));
  const paths = () =>
    screen
      .getAllByRole("link")
      .map((link) => link.querySelector("svg[aria-hidden] path")?.getAttribute("d"));
  const expected = sites.map(([, mark]) => mark.path);
  expect(paths()).toEqual(expected);
  await act(async () => view.rerender(draw(false)));
  expect(paths()).toEqual(expected);
  expect(read).not.toHaveBeenCalled();
});

test("lookalikes, credentials and custom ports do not get a bundled mark", async () => {
  const read = vi.fn(async () => null);
  const lookalikes = ["wikipedia.org.example.com", "notstackoverflow.com", "notnpmjs.com"];
  const hosts = [
    ...lookalikes,
    "user@en.wikipedia.org",
    ":pass@stackoverflow.com",
    "www.npmjs.com:8080",
  ];
  await act(async () => {
    render(
      <CitationIcons.Provider value={read}>
        <Markdown text={hosts.map((host) => `[Source](https://${host}/)`).join(" ")} />
      </CitationIcons.Provider>,
    );
  });
  const links = screen.getAllByRole("link");
  expect(links).toHaveLength(hosts.length);
  for (const link of links) expect(link.querySelector(".lucide-globe")).not.toBeNull();
  expect(read.mock.calls).toEqual(lookalikes.map((host) => [host]));
});
