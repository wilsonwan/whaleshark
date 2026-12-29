import { missionLimits } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { failed, MissionError } from "../sessions";
import { serverWithFiles, settle } from "../test/library";
import { missionId } from "../test/missions";
import { fromDialog, fromDrop } from "./chosen-files";
import { adderOf, type Choice } from "./library-add";
import { libraryOf } from "./library-store";

type Server = ReturnType<typeof serverWithFiles>;

const text = (path: string, words = path) => {
  const file = new File([words], path.split("/").at(-1)!);
  return Object.assign(file, path.includes("/") && { webkitRelativePath: path });
};
const sized = (name: string, size: number) =>
  Object.defineProperty(new File([], name), "size", { value: size });
const chosen = (...paths: string[]) => fromDialog(paths.map((path) => text(path)));

const adderFor = ({ store }: Server) => adderOf(store, missionId);
async function add(server: Server, chosen: Choice["chosen"], folder = "") {
  adderFor(server).add({ source: server.source, folder, chosen });
  await settle();
}
const step = (server: Server) => adderFor(server).snapshot().step;
const report = (server: Server) => adderFor(server).snapshot().report;
/** Ends each upload that begins, until there is none. */
async function finish(server: Server, from = 0) {
  for (let at = from; at < server.uploads.length; at++) await server.uploads[at]!.end();
}

describe("what is chosen", () => {
  test("a whole folder keeps its shape, and leaves out hidden files and packages", async () => {
    const server = serverWithFiles();
    await add(
      server,
      chosen(
        "site/index.html",
        "site/img/logo.svg",
        "site/.git/HEAD",
        "site/.git/config",
        "site/node_modules/a/index.js",
        "site/img/.DS_Store",
      ),
    );
    await finish(server);
    expect(server.paths()).toEqual(["site", "site/img", "site/img/logo.svg", "site/index.html"]);
    expect(report(server)).toEqual({
      refusals: [],
      notAdded: [],
      leftOut: 3,
      total: 2,
      missing: 0,
    });
    expect(server.calls.at(-1)?.params).toHaveProperty("fromFolder", true);
  });

  test("below another folder only the app asks what is left out", async () => {
    const server = serverWithFiles([{ path: "node" }]);
    await add(server, chosen(".config/a.txt", ".config/.b/c.txt"), "node");
    await finish(server);
    expect(server.paths()).toEqual(["node", "node/.config", "node/.config/a.txt"]);
    const adds = server.calls.filter(({ method }) => method === "missions.libraryAdd");
    expect(adds.map(({ params }) => params)).toEqual([
      expect.not.objectContaining({ fromFolder: true }),
    ]);
  });

  test("a hidden file that is chosen by itself is added", async () => {
    const server = serverWithFiles();
    await add(server, chosen(".env"));
    await finish(server);
    expect(server.paths()).toEqual([".env"]);
    expect(report(server)).toBeUndefined();
  });

  test("a dropped folder is read to its end, and one that is left out is not opened", async () => {
    const names = Array.from({ length: 230 }, (_, index) => `${index}.txt`);
    const file = (name: string) => ({
      name,
      isDirectory: false,
      file: (done: (file: File) => void) => done(text(name)),
    });
    const folder = (name: string, children: { name: string }[]) => ({
      name,
      isDirectory: true,
      createReader: () => {
        const left = [...children];
        return {
          readEntries: (done: (some: unknown[]) => void) => done(left.splice(0, 100)),
        };
      },
    });
    const closed = {
      ...folder("node_modules", []),
      createReader: () => {
        throw new Error("It was opened.");
      },
    };
    const unreadable = {
      name: "secret",
      isDirectory: true,
      createReader: () => ({
        readEntries: (_: unknown, fail: (problem: Error) => void) => fail(new Error("No")),
      }),
    };
    const top = folder("site", [...names.map(file), closed, unreadable]);
    const items = [
      { kind: "file", webkitGetAsEntry: () => top },
      { kind: "file", webkitGetAsEntry: () => file("a.txt"), getAsFile: () => text("a.txt") },
      { kind: "string" },
    ];
    const read = fromDrop({ items, files: [] } as unknown as DataTransfer);
    const dropped = await read(new AbortController().signal);
    expect(dropped.files).toHaveLength(231);
    expect(dropped.files.map(({ path }) => path)).toContain("site/229.txt");
    expect(dropped.leftOut).toBe(1);
    expect(dropped.notAdded).toEqual([{ path: "site/secret", reason: "It could not be read." }]);
  });

  test("a path is stored in one form, and the second of two that are equal is not added", async () => {
    const server = serverWithFiles();
    await add(server, chosen("Cafe\u0301.txt", "Caf\u00e9.txt"));
    await finish(server);
    expect(server.paths()).toEqual(["Caf\u00e9.txt"]);
    expect(report(server)?.notAdded).toEqual([
      { path: "Caf\u00e9.txt", reason: "It was chosen twice." },
    ]);
  });

  test("files that cannot be kept are named, and the others are added", async () => {
    const server = serverWithFiles([{ path: "menu" }, { path: "plan", content: "a file" }]);
    const { fileBytes } = server.library.limits;
    await add(
      server,
      fromDialog([
        text("menu"),
        text("plan/a.txt"),
        text(`${"a".repeat(260)}.txt`),
        text("a/b/c/d/e/f/g/h/i/j/k.txt"),
        sized("film.mov", fileBytes + 1),
        text("good.txt"),
      ]),
    );
    await finish(server);
    expect(server.paths()).toEqual(["good.txt", "menu", "plan"]);
    expect(report(server)?.notAdded.map(({ reason }) => reason)).toEqual([
      "A folder has this name.",
      "A file has the name of the folder “plan”.",
      expect.stringContaining("too long"),
      "It is too many folders deep.",
      "One file can have at most 20 MiB.",
    ]);
  });
});

describe("the limits", () => {
  const limited = (limits: Partial<Server["library"]["limits"]>) => {
    const server = serverWithFiles([{ path: "old.txt", content: "12345" }]);
    server.library.limits = { ...server.library.limits, ...limits };
    return server;
  };

  test("the last file that fits is added, and with one more nothing is", async () => {
    const server = limited({ files: 3 });
    await add(server, chosen("a", "b", "c"));
    expect(server.uploads).toHaveLength(0);
    expect(report(server)?.refusals).toEqual([
      "Nothing was added. A project holds at most 3 files. There is room for 2 more, and you chose 3 new ones.",
    ]);
    adderFor(server).dismissReport();
    await add(server, chosen("a", "b"));
    await finish(server);
    expect(server.paths()).toEqual(["a", "b", "old.txt"]);
    expect(report(server)).toBeUndefined();
  });

  test("folders count as well, each once", async () => {
    const server = limited({ folders: 2 });
    await add(server, chosen("a/b/c/1", "a/2"));
    expect(report(server)?.refusals[0]).toContain("at most 2 folders. There is room for 2 more");
    await add(server, chosen("a/b/1", "a/b/2", "a/3"));
    await finish(server);
    expect(server.paths()).toHaveLength(6);
  });

  test("a file that is replaced makes room for the new one", async () => {
    const server = limited({ files: 1, bytes: 8 });
    await add(server, fromDialog([text("old.txt", "12345678")]));
    expect(step(server).kind).toBe("asking");
    adderFor(server).answer("replace");
    await settle();
    await finish(server);
    expect(server.library.shown.map(({ size }) => size)).toEqual([8]);
    await add(server, fromDialog([text("old.txt", "123456789")]));
    expect(report(server)?.refusals[0]).toMatch(
      /at most 8 bytes together\. There is room for 8 bytes, and you chose 9 bytes/,
    );
  });

  test("the words of the server end the rest", async () => {
    const server = serverWithFiles();
    await add(server, chosen("a", "b", "c"));
    await server.uploads[0]!.end();
    server.library.limits = { ...server.library.limits, files: 1 };
    await server.uploads[1]!.end();
    const reason = "A project holds at most 1 files. Remove some first.";
    expect(report(server)?.notAdded).toEqual([
      { path: "b", reason },
      { path: "c", reason },
    ]);
    expect(report(server)).toMatchObject({ total: 3, missing: 2 });
    expect(server.uploads).toHaveLength(2);
    expect(step(server).kind).toBe("idle");

    server.library.limits = { ...server.library.limits, files: 3 };
    adderFor(server).retry();
    await settle();
    await finish(server, 2);
    expect(server.uploads.map(({ name }) => name)).toEqual(["a", "b", "c"]);
    expect(server.paths()).toEqual(["a", "b", "c"]);
    expect(report(server)).toBeUndefined();
  });

  test("a retry while the project is full keeps the upload until there is room", async () => {
    const server = limited({ files: 2 });
    const adder = adderFor(server);
    const old = server.library.shown[0]!;
    await add(server, chosen("plan.md"));
    server.library.put({ path: "other.txt", content: "from a thread" });
    server.publish();
    await server.uploads[0]!.end();
    expect(adder.canRetry).toBe(true);

    adder.retry();
    await settle();
    expect(adder.canRetry).toBe(true);
    expect(report(server)).toMatchObject({
      total: 1,
      missing: 1,
      notAdded: [{ path: "plan.md", reason: expect.stringContaining("There is room for 0 more") }],
    });
    expect(server.count("missions.libraryAdd")).toBe(1);

    await server.store.call("missions.libraryRemove", {
      id: missionId,
      entry: old.id,
      removed: true,
    });
    adder.retry();
    await settle();
    expect(server.paths()).toEqual(["other.txt", "plan.md"]);
    expect(server.uploads).toHaveLength(1);
    expect(report(server)).toBeUndefined();
  });

  test("the report counts each choice once, and all of its files when nothing was added", async () => {
    const server = limited({ files: 3 });
    const large = sized("large", server.library.limits.fileBytes + 1);
    await add(server, fromDialog([large, text("a")]));
    await server.uploads[0]!.end(failed("The server could not store it.", "failed"));
    expect(report(server)).toMatchObject({ total: 2, missing: 2 });
    await add(server, chosen("b", "c", "d"));
    expect(report(server)).toMatchObject({ total: 5, missing: 5 });
    await add(server, chosen("e", "g/.hidden/f"));
    await finish(server, 1);
    expect(report(server)).toMatchObject({ total: 6, missing: 5, leftOut: 1 });
  });
});

describe("files that are there", () => {
  const three = [
    { path: "logo.svg", content: "old", pinned: true },
    { path: "menu.pdf", content: "old" },
  ];

  test("one question is asked for all of them, and Replace keeps the pin", async () => {
    const server = serverWithFiles(three);
    await add(server, chosen("logo.svg", "menu.pdf", "new.txt"));
    expect(step(server)).toEqual({
      kind: "asking",
      taken: ["logo.svg", "menu.pdf"],
      hasOthers: true,
    });
    adderFor(server).answer("replace");
    await settle();
    await finish(server);
    expect(server.library.shown).toHaveLength(3);
    expect(server.library.shown.find(({ path }) => path === "logo.svg")).toMatchObject({
      size: 8,
      pinned: true,
    });
    expect(server.library.entries.filter(({ replacedBy }) => replacedBy)).toHaveLength(2);
  });

  test("only the others are added, or none", async () => {
    const server = serverWithFiles(three);
    await add(server, chosen("logo.svg", "new.txt"));
    adderFor(server).answer("others");
    await settle();
    await finish(server);
    expect(server.uploads.map(({ name }) => name)).toEqual(["new.txt"]);
    await add(server, chosen("logo.svg"));
    expect(step(server)).toMatchObject({ hasOthers: false });
    adderFor(server).answer("cancel");
    await settle();
    expect(step(server).kind).toBe("idle");
    expect(server.uploads).toHaveLength(1);
  });

  test("a path that somebody else took meanwhile is not added, with the words of the server", async () => {
    const server = serverWithFiles();
    await add(server, chosen("a.txt", "b.txt"));
    server.library.put({ path: "a.txt", content: "from a thread" });
    await finish(server);
    expect(report(server)?.notAdded).toEqual([
      { path: "a.txt", reason: "The project already has a file “a.txt”." },
    ]);
    expect(server.paths()).toEqual(["a.txt", "b.txt"]);
    adderFor(server).retry();
    await settle();
    expect(step(server)).toEqual({ kind: "asking", taken: ["a.txt"], hasOthers: false });
    adderFor(server).answer("cancel");
    await settle();
    expect(server.count("missions.libraryAdd")).toBe(2);
  });
});

describe("sending", () => {
  test("one file goes after the other, and the list shows each at once", async () => {
    const server = serverWithFiles();
    const { snapshot } = libraryOf(server.store, missionId);
    await add(server, chosen("a", "b", "c"));
    expect(step(server)).toEqual({ kind: "sending", at: 1, total: 3, name: "a" });
    expect(server.uploads).toHaveLength(1);
    await server.uploads[0]!.end();
    expect(step(server)).toMatchObject({ at: 2, name: "b" });
    expect(snapshot().list?.entries.map(({ path }) => path)).toEqual(["a"]);
    await finish(server, 1);
    expect(server.mostUploads).toBe(1);
    expect(adderFor(server).snapshot()).toEqual({
      step: { kind: "idle" },
      report: undefined,
      said: "Added 3 files.",
    });
  });

  test("Stop leaves what is there, and what waits behind it goes on", async () => {
    const server = serverWithFiles();
    await add(server, chosen("a", "b", "c"));
    await add(server, chosen("later"));
    await server.uploads[0]!.end();
    adderFor(server).stop();
    await server.uploads[1]!.end();
    expect(step(server)).toMatchObject({ kind: "sending", name: "later" });
    await finish(server, 2);
    expect(server.paths()).toEqual(["a", "later"]);
    expect(server.mostUploads).toBe(1);
  });

  test("a second choice is compared again when its turn comes", async () => {
    const server = serverWithFiles();
    await add(server, chosen("a", "b"));
    await add(server, chosen("b", "c"));
    await server.uploads[0]!.end();
    expect(step(server).kind).toBe("sending");
    await server.uploads[1]!.end();
    expect(step(server)).toEqual({ kind: "asking", taken: ["b"], hasOthers: true });
    adderFor(server).answer("others");
    await settle();
    await finish(server, 2);
    expect(server.paths()).toEqual(["a", "b", "c"]);
  });

  test("a file that cannot be uploaded is named, and the next one follows", async () => {
    const server = serverWithFiles();
    await add(server, chosen("a", "b"));
    await server.uploads[0]!.end(failed("The server could not store it.", "failed"));
    await finish(server, 1);
    expect(server.paths()).toEqual(["b"]);
    expect(report(server)?.notAdded).toEqual([
      { path: "a", reason: "The server could not store it." },
    ]);
  });

  test("retrying keeps the destination folder and other refusals without double counting", async () => {
    const server = serverWithFiles([{ path: "plans" }]);
    const adder = adderFor(server);
    const large = sized("large", server.library.limits.fileBytes + 1);
    await add(server, fromDialog([large, text("tea.md")]), "plans");
    const busy = failed<{ id: string }>("Busy.", "failed");
    await server.uploads[0]!.end(busy);
    adder.retry();
    await settle();
    await server.uploads[1]!.end(busy);
    expect(report(server)).toMatchObject({ total: 2, missing: 2 });
    adder.retry();
    await settle();
    await finish(server, 2);
    expect(server.paths()).toEqual(["plans", "plans/tea.md"]);
    expect(report(server)).toMatchObject({
      total: 2,
      missing: 1,
      notAdded: [{ path: "plans/large" }],
    });
    expect(adder.canRetry).toBe(false);
  });

  test("retrying a later choice leaves dismissed files alone", async () => {
    const server = serverWithFiles();
    const adder = adderFor(server);
    const busy = failed<{ id: string }>("Busy.", "failed");
    await add(server, chosen("first"));
    await server.uploads[0]!.end(busy);
    adder.dismissReport();
    await add(server, chosen("second"));
    await server.uploads[1]!.end(busy);
    adder.retry();
    await settle();
    await finish(server, 2);
    expect(server.paths()).toEqual(["second"]);
  });
});

describe("a lost connection", () => {
  test("retrying a failed list compares the original choice without reading it again", async () => {
    const server = serverWithFiles([{ path: "plan.md", content: "old" }]);
    const busy = new MissionError("The files are busy.");
    vi.spyOn(server.store, "call").mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    const read = vi.fn(chosen("plan.md", "Brand/logo.svg"));
    await add(server, read);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(step(server)).toMatchObject({ kind: "retry", total: 2, message: busy.message });
      expect(server.uploads).toHaveLength(0);
      adderFor(server).goOn();
      await settle();
    }
    expect(read).toHaveBeenCalledOnce();
    expect(step(server)).toEqual({ kind: "asking", taken: ["plan.md"], hasOthers: true });
    adderFor(server).answer("others");
    await settle();
    await finish(server);
    expect(server.uploads.map(({ name }) => name)).toEqual(["logo.svg"]);
    expect(report(server)).toBeUndefined();
  });

  test("a stopped choice stays stopped if the first list of files never arrives", async () => {
    const server = serverWithFiles();
    server.holds = true;
    await add(server, chosen("plan.md"));
    expect(step(server).kind).toBe("comparing");
    adderFor(server).stop();
    await server.connect(false);
    await server.release();
    expect(step(server).kind).toBe("idle");
    expect(report(server)).toBeUndefined();
    expect(server.uploads).toHaveLength(0);
  });

  test("Go on begins with the file that was under way", async () => {
    const server = serverWithFiles();
    await add(server, chosen("a", "b", "c"));
    await server.uploads[0]!.end();
    await server.connect(false);
    await server.uploads[1]!.end(server.lost);
    expect(step(server)).toEqual({ kind: "paused", added: 1, total: 3 });
    await server.connect(true);
    expect(step(server).kind).toBe("paused");
    adderFor(server).goOn();
    await settle();
    await finish(server, 2);
    expect(server.uploads.map(({ name }) => name)).toEqual(["a", "b", "b", "c"]);
    expect(server.paths()).toEqual(["a", "b", "c"]);
    expect(adderFor(server).snapshot().said).toBe("Added 3 files.");
  });

  async function lostAfterUpload() {
    const server = serverWithFiles();
    await add(server, chosen("a"));
    server.holds = true;
    await server.uploads[0]!.end();
    await server.connect(false);
    await server.release();
    server.holds = false;
    expect(step(server)).toEqual({ kind: "paused", added: 0, total: 1 });
    await server.connect(true);
    return server;
  }

  test("a finished upload is not sent again, and the file is there once", async () => {
    const server = await lostAfterUpload();
    adderFor(server).goOn();
    await settle();
    expect(server.uploads).toHaveLength(1);
    expect(server.count("missions.libraryAdd")).toBe(2);
    expect(server.paths()).toEqual(["a"]);
    expect(step(server).kind).toBe("idle");
    expect(report(server)).toBeUndefined();
  });

  test("an upload that the server forgot is sent again", async () => {
    const server = await lostAfterUpload();
    server.library.entries = [];
    server.stored.clear();
    adderFor(server).goOn();
    await settle();
    expect(server.uploads).toHaveLength(2);
    await finish(server, 1);
    expect(server.paths()).toEqual(["a"]);
    expect(report(server)).toBeUndefined();
  });

  test("Dismiss ends it, and what was chosen while offline waits as well", async () => {
    const server = serverWithFiles();
    await server.connect(false);
    await add(server, chosen("a", "b"));
    expect(step(server)).toEqual({ kind: "paused", added: 0, total: 2 });
    adderFor(server).stop();
    await settle();
    expect(step(server).kind).toBe("idle");
    expect(server.calls).toEqual([]);
  });
});

test("two computers add at the same time, each to its own project", async () => {
  const [one, two] = [serverWithFiles(), serverWithFiles()];
  await add(one, chosen("a"));
  await add(two, chosen("b"));
  expect(step(two)).toMatchObject({ kind: "sending", name: "b" });
  await finish(two);
  expect(step(one)).toMatchObject({ kind: "sending", name: "a" });
  await finish(one);
  expect([one.paths(), two.paths()]).toEqual([["a"], ["b"]]);
});

test("the sample keeps to the limits of the protocol", () => {
  expect(serverWithFiles().library.limits).toMatchObject({
    files: missionLimits.library,
    folders: missionLimits.libraryFolders,
    bytes: missionLimits.libraryBytes,
  });
});
