import { mkdirSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  encodeMessage,
  errorCode,
  maxImagePageBytes,
  maxReadImageBytes,
  maxReadSvgBytes,
  type ImageSource,
  type ImagesReadResult,
} from "@whaleshark/protocol";
import { beforeAll, expect, test, vi } from "vite-plus/test";
import {
  commitAll,
  git,
  initRepository,
  testGitEnvironment,
  write,
  type GitEnvironment,
} from "./git-test-support.ts";
import { namesAddress } from "./images.ts";
import {
  addProject,
  connect,
  folder,
  refusal,
  root,
  socketPath,
  start,
  kinds,
  known,
  startSession,
  timeline,
  turn,
  useSessionServers,
  waitForTimeline,
} from "./test-session-server.ts";
import { RawClient, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

useSessionServers("all");

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const png = (name: string, size = 64) => {
  const image = Buffer.alloc(size, name);
  image.set(pngSignature);
  return image;
};

let env: GitEnvironment;
let client: ProtocolClient;
let project: string;
let session: string;

beforeAll(async () => {
  env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "art/logo.png", png("committed"));
  write(folder, "gone.png", png("gone"));
  write(folder, "moved.png", png("moved"));
  write(folder, "still.png", png("still"));
  commitAll(env, folder);
  git(env, folder, "update-ref", "refs/remotes/origin/main", "main");
  git(env, folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(env, folder, "checkout", "-q", "-b", "work");
  await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
  client = await connect();
  project = await addProject(client);
  session = await startSession(client, "fake", project);
});

type After = { version: string; offset: number };

const page = (source: ImageSource, after?: After) =>
  client.client.call("images.read", after === undefined ? { source } : { source, after });

const code = async (source: ImageSource, after?: After) =>
  (await refusal(page(source, after))).code;

const bytesOf = ({ data }: ImagesReadResult) => Buffer.from(data, "base64");

const versionOf = async (path: string) =>
  (await client.client.call("files.read", { target: { session }, path })).version;

const file = async (path: string): Promise<ImageSource> => ({
  kind: "file",
  session,
  path,
  version: await versionOf(path),
});

const change = (
  path: string,
  side: "staged" | "unstaged" | "base",
  end: "before" | "after",
  of = session,
): ImageSource => ({ kind: "change", session: of, path, side, end });

async function itemOf(kind: "user" | "agent", of: string): Promise<string> {
  const items = known(await timeline(client, of));
  return items.findLast((item) => item.kind === kind)!.id;
}

async function replied(text: string) {
  const own = await startSession(client, "fake", project);
  await turn(client, own, `/echo ${text}`);
  return { session: own, item: await itemOf("agent", own) };
}

test("a picture sent in an answer is read only from that request", async () => {
  const own = await startSession(client, "fake", project);
  await turn(client, own, "question");
  const request = known(await timeline(client, own)).find((item) => item.kind === "request")!;
  const { attachment } = await client.client.upload({ name: "plan.png", bytes: png("plan") });
  const source = {
    kind: "sent" as const,
    session: own,
    item: request.id,
    attachment: attachment.id,
  };
  expect(await code(source)).toBe(errorCode.notFound);
  const params = {
    session: own,
    request: request.request,
    answer: {
      kind: "question" as const,
      answers: [
        { chosen: [], written: null, attachments: [attachment.id] },
        { chosen: ["Lint"], written: null },
      ],
    },
  };
  const older = await RawClient.connect(socketPath);
  try {
    older.hello();
    older.write(encodeMessage({ type: "request", id: 1, method: "sessions.answer", params }));
    expect(await older.reply(1)).toMatchObject({ error: { code: errorCode.unsupported } });
  } finally {
    older.destroy();
  }
  expect(await timeline(client, own)).toContainEqual(
    expect.objectContaining({ request: request.request, outcome: "open" }),
  );
  await client.client.call("sessions.answer", params);
  expect(await page(source)).toMatchObject({ mediaType: "image/png", size: 64 });
  expect(await code({ ...source, item: await itemOf("user", own) })).toBe(errorCode.notFound);
});

test("an image is read from the message it was sent with, and from no other", async () => {
  const upload = async (name: string, bytes: Buffer) =>
    (await client.client.upload({ name, bytes })).attachment.id;
  const large = png("photo", maxImagePageBytes + 5);
  const image = await upload("photo.png", large);
  const text = await upload("a.png", Buffer.from("no"));
  const unsent = await upload("unsent.png", png("unsent"));
  const own = await startSession(client, "fake", project);
  await client.client.call("sessions.send", {
    session: own,
    text: "/echo thanks",
    attachments: [image, text],
  });
  await waitForTimeline(
    own,
    async () => (kinds(await timeline(client, own)).includes("agent") ? true : undefined),
    30_000,
    () => "No reply came",
  );
  const item = await itemOf("user", own);
  const sent = (attachment: string, more = {}): ImageSource => ({
    kind: "sent",
    session: own,
    item,
    attachment,
    ...more,
  });

  const first = await page(sent(image));
  const last = await page(sent(image), { version: first.version, offset: first.next! });

  expect(first).toMatchObject({ mediaType: "image/png", size: large.length });
  expect(last.next).toBeNull();
  expect(Buffer.concat([bytesOf(first), bytesOf(last)]).equals(large)).toBe(true);
  expect(await code(sent(text))).toBe(errorCode.notFound);
  expect(await code(sent(unsent))).toBe(errorCode.notFound);
  expect(await code(sent(image, { session }))).toBe(errorCode.notFound);
  expect(await code(sent(image, { item: await itemOf("agent", own) }))).toBe(errorCode.notFound);
});

test("an image of a reply is found in the session's folder, however its address is written", async () => {
  write(folder, "shots/a b.png", png("shot"));
  const absolute = join(folder, "shots/a%20b.png");
  const addresses = ["shots/a%20b.png", "./shots//a%20b.png", absolute, `file://${absolute}`];
  const reply = await replied(addresses.map((address) => `![shot](${address})`).join(" "));

  for (const address of addresses) {
    expect(bytesOf(await page({ kind: "reply", ...reply, address }))).toEqual(png("shot"));
  }
});

test.each(["![Map](\nart/map.png)", "> ![Map](\n> art/map.png)", "- > ![Map](\n  > art/map.png)"])(
  "reads a picture with its address on the next line in %s",
  async (text) => {
    write(folder, "art/map.png", png("map"));
    const reply = await replied(text);
    expect(bytesOf(await page({ kind: "reply", ...reply, address: "art/map.png" }))).toEqual(
      png("map"),
    );
  },
);

test("a picture address continues at the same quote depth", () => {
  expect(namesAddress("1. > ![Map](\n   > art/map.png)", "art/map.png")).toBe(true);
  expect(namesAddress("- ![Map](\n  > art/map.png)", "art/map.png")).toBe(false);
  expect(namesAddress(">> ![Map](\n> > <art/map.png>)", "art/map.png")).toBe(true);
  expect(namesAddress("![Map](\n> art/map.png)", "art/map.png")).toBe(false);
  expect(namesAddress("> ![Map](\n>> art/map.png)", "art/map.png")).toBe(false);
});

test("angle brackets give the full picture address including spaces", () => {
  const text = "![Map](\n<map.png backup.png>)";
  expect(namesAddress(text, "map.png backup.png")).toBe(true);
  expect(namesAddress(text, "map.png")).toBe(false);
});

test("a reply gives no file that it does not name, that lies outside the folder or that a link leads out to", async () => {
  write(folder, "seen.png", png("seen"));
  write(root, "beside.png", png("beside"));
  symlinkSync(join(root, "beside.png"), join(folder, "way-out.png"));
  symlinkSync(root, join(folder, "up"));
  const outside = [
    "../beside.png",
    "%2E%2E/beside.png",
    join(root, "beside.png"),
    "way-out.png",
    "up/beside.png",
    ".git/logo.png",
    "https://example.com/a.png",
  ];
  const reply = await replied(
    `seen.png ${outside.map((address) => `![it](${address})`).join(" ")}`,
  );

  expect(await code({ kind: "reply", ...reply, address: "seen.png" })).toBe(errorCode.notFound);
  expect(await code({ kind: "reply", ...reply, address: "beside.png" })).toBe(errorCode.notFound);
  for (const address of outside) {
    expect(await code({ kind: "reply", ...reply, address })).toBe(errorCode.outsideFolder);
  }
});

test("an SVG of a reply is given to a client that asks for one, and only when it can be drawn", async () => {
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><desc>${"a mug ".repeat(60_000)}</desc></svg>`;
  write(folder, "mug.svg", drawing);
  write(folder, "torn.svg", "<svg><g></svg>");
  write(folder, "words.svg", "just words");
  write(folder, "large.svg", `<svg>${" ".repeat(maxReadSvgBytes)}</svg>`);
  const names = ["mug.svg", "torn.svg", "words.svg", "large.svg"];
  const reply = await replied(names.map((name) => `![it](${name})`).join(" "));
  const read = (address: string, after?: After) =>
    client.client.call("images.read", {
      source: { kind: "reply", ...reply, address },
      svg: true,
      ...(after && { after }),
    });

  const first = await read("mug.svg");
  const last = await read("mug.svg", { version: first.version, offset: first.next! });

  expect(first.mediaType).toBe("image/svg+xml");
  expect(Buffer.concat([first, last].map(bytesOf)).toString()).toBe(drawing);
  expect(last.next).toBeNull();
  expect(await code({ kind: "reply", ...reply, address: "mug.svg" })).toBe(errorCode.invalidParams);
  expect((await refusal(read("torn.svg"))).code).toBe(errorCode.invalidParams);
  expect((await refusal(read("words.svg"))).code).toBe(errorCode.invalidParams);
  expect((await refusal(read("large.svg"))).code).toBe(errorCode.tooLarge);
});

test("a drawing in Files needs an opt-in, a matching version and the same checks as a reply", async () => {
  write(folder, "map.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const source = await file("map.svg");
  const read = (source: ImageSource) => client.client.call("images.read", { source, svg: true });
  expect(await code(source)).toBe(errorCode.invalidParams);
  expect((await read(source)).mediaType).toBe("image/svg+xml");
  write(folder, "map.svg", '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>');
  expect((await refusal(read(source))).code).toBe(errorCode.changed);
  write(folder, "map.svg", "<svg><g></svg>");
  expect((await refusal(read(await file("map.svg")))).code).toBe(errorCode.invalidParams);
});

test("without file-views an SVG can still be read for a reply but not for Files", async () => {
  write(folder, "old.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const reply = await replied("![Drawing](old.svg)");
  const old = await RawClient.connect(socketPath);
  const read = (id: number, source: ImageSource) => {
    old.write(
      encodeMessage({ type: "request", id, method: "images.read", params: { source, svg: true } }),
    );
    return old.reply(id);
  };
  try {
    old.hello();
    expect(await read(1, { kind: "reply", ...reply, address: "old.svg" })).toMatchObject({
      result: { mediaType: "image/svg+xml" },
    });
    expect(await read(2, await file("old.svg"))).toMatchObject({
      error: { code: errorCode.invalidParams },
    });
  } finally {
    old.destroy();
  }
});

test("an address counts only where the Markdown gives it to an image or a link", () => {
  expect(namesAddress(`![Map](${" ".repeat(32)}<art/map.png>)`, "art/map.png")).toBe(true);
  expect(namesAddress("![Map](\r\n\tart/map.png)", "art/map.png")).toBe(true);
  expect(namesAddress("![Map](\nart/map.png)", "map.png")).toBe(false);
  expect(namesAddress("![Map](\n\nart/map.png)", "art/map.png")).toBe(false);
  expect(namesAddress("see ![a](x.png)", "x.png")).toBe(true);
  expect(namesAddress('![a](<x y.png> "title")', "x y.png")).toBe(true);
  expect(namesAddress("![a][b]\n\n[b]: x.png", "x.png")).toBe(true);
  expect(namesAddress("x.png and ![a](x.png)", "x.png")).toBe(true);
  expect(namesAddress("the file x.png", "x.png")).toBe(false);
  expect(namesAddress("![a](dir/x.png)", "x.png")).toBe(false);
  expect(namesAddress("![a](x.png.txt)", "x.png")).toBe(false);
});

test("a file of the session comes in pages, only as the version that was opened", async () => {
  const large = png("large", maxImagePageBytes * 2 + 5);
  write(folder, "large.png", large);
  const source = await file("large.png");

  const pages = [await page(source)];
  for (let next = pages[0]!.next; next !== null; next = pages.at(-1)!.next) {
    pages.push(await page(source, { version: pages[0]!.version, offset: next }));
  }

  expect(pages.map(({ next }) => next)).toEqual([maxImagePageBytes, maxImagePageBytes * 2, null]);
  expect(Buffer.concat(pages.map(bytesOf)).equals(large)).toBe(true);
  const { version } = pages[0]!;
  expect(await code(source, { version, offset: large.length })).toBe(errorCode.changed);

  write(folder, "large.png.new", png("other", large.length));
  renameSync(join(folder, "large.png.new"), join(folder, "large.png"));
  expect(await code(source)).toBe(errorCode.changed);
  expect(await code(source, { version, offset: maxImagePageBytes })).toBe(errorCode.changed);
});

test("what is not an image, is too large, is missing or lies outside the folder is refused", async () => {
  write(folder, "notes.png", "just words");
  write(folder, "empty.png");
  write(folder, "drawing.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>');
  write(folder, "huge.png", png("huge", maxReadImageBytes + 1));
  write(root, "outside.png", png("outside"));
  symlinkSync(join(root, "outside.png"), join(folder, "link.png"));
  const guessed = (path: string): ImageSource => ({ kind: "file", session, path, version: "1" });

  for (const path of ["notes.png", "empty.png", "drawing.svg"]) {
    expect(await code(await file(path))).toBe(errorCode.invalidParams);
  }
  expect(await code(await file("huge.png"))).toBe(errorCode.tooLarge);
  expect(await code(guessed("nowhere.png"))).toBe(errorCode.notFound);
  expect(await code(guessed("link.png"))).toBe(errorCode.outsideFolder);
  expect(await code({ ...guessed("notes.png"), session: "no-such-session" } as ImageSource)).toBe(
    errorCode.notFound,
  );
});

test("each end of a changed image is read, from a session of a folder inside the repository too", async () => {
  write(folder, "art/logo.png", png("staged"));
  git(env, folder, "add", "art/logo.png");
  write(folder, "art/logo.png", png("on disk"));
  mkdirSync(join(folder, "app"), { recursive: true });
  const { id: inner } = (await client.client.call("projects.add", { path: join(folder, "app") }))
    .project;
  const inside = await startSession(client, "fake", inner);

  for (const of of [session, inside]) {
    const read = async (side: "staged" | "unstaged" | "base", end: "before" | "after") =>
      bytesOf(await page(change("art/logo.png", side, end, of)));
    expect(await read("staged", "before")).toEqual(png("committed"));
    expect(await read("staged", "after")).toEqual(png("staged"));
    expect(await read("unstaged", "before")).toEqual(png("staged"));
    expect(await read("unstaged", "after")).toEqual(png("on disk"));
    expect(await read("base", "before")).toEqual(png("committed"));
    expect(await read("base", "after")).toEqual(png("on disk"));
  }
});

test("a renamed, removed or new image has the ends it has, and an unchanged one has none", async () => {
  git(env, folder, "rm", "-q", "gone.png");
  git(env, folder, "mv", "moved.png", "elsewhere.png");
  write(folder, "new.png", png("new"));

  expect(await code(change("gone.png", "staged", "after"))).toBe(errorCode.notFound);
  expect(bytesOf(await page(change("gone.png", "staged", "before")))).toEqual(png("gone"));
  expect(bytesOf(await page(change("moved.png", "staged", "before")))).toEqual(png("moved"));
  expect(bytesOf(await page(change("elsewhere.png", "staged", "after")))).toEqual(png("moved"));
  expect(bytesOf(await page(change("new.png", "unstaged", "after")))).toEqual(png("new"));
  expect(await code(change("new.png", "unstaged", "before"))).toBe(errorCode.notFound);
  for (const side of ["staged", "unstaged", "base"] as const) {
    expect(await code(change("still.png", side, "after"))).toBe(errorCode.notFound);
  }
});

test("an image in Git that is too large, or is none, is refused", async () => {
  write(folder, "big.png", png("big", maxReadImageBytes + 1));
  write(folder, "words.png", "words");
  git(env, folder, "add", "big.png", "words.png");

  expect(await code(change("big.png", "staged", "after"))).toBe(errorCode.tooLarge);
  expect(await code(change("words.png", "staged", "after"))).toBe(errorCode.invalidParams);
});

test("a session reads both ends of a committed picture after another edit", async () => {
  const path = "art/logo.png";
  write(folder, path, png("saved\0"));
  git(env, folder, "commit", "-qm", "Save the picture", "--", path);
  write(folder, path, png("later"));
  const target = { session };
  const list = await client.client.call("git.commits", { target, offset: 0 });
  const commit = list.commits[0]!.id;
  expect((await client.client.call("git.baseFiles", { target, commit })).files).toEqual([
    { path, change: "modified" },
  ]);
  expect(
    (await client.client.call("git.diff", { target, commit, side: "commit", path })).shown,
  ).toBe("binary");
  for (const end of ["before", "after"] as const) {
    const image = await page({ kind: "change", session, path, side: "commit", commit, end });
    expect(bytesOf(image)).toEqual(png(end === "before" ? "committed" : "saved\0"));
  }
});
