import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { letterIcon, maxIconBytes, maxIconChoices, methods } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { systemFiles, type FilesSystem } from "./files-system.ts";
import { iconImage } from "./project-icon-image.ts";
import { maxFolderNames } from "./project-icon-search.ts";
import { iconTimeLimitMs, maxRunningIconSearches, ProjectIcons } from "./project-icons.ts";
import { TestClock } from "./test-sessions.ts";

let root: string;
let project: string;
beforeEach(() => {
  chosen = undefined;
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-icons-")));
  project = join(root, "project");
  mkdirSync(project);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function png(width: number, height = width, mark = 0): Buffer {
  const bytes = Buffer.alloc(40, mark);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(bytes);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function ico(...sides: number[]): Buffer {
  const bytes = Buffer.alloc(6 + sides.length * 16);
  bytes.writeUInt16LE(1, 2);
  bytes.writeUInt16LE(sides.length, 4);
  for (const [index, side] of sides.entries())
    bytes.fill(side % 256, 6 + index * 16, 8 + index * 16);
  return bytes;
}

const svg = (box = "0 0 24 24") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"/>`;

function write(path: string, content: string | Buffer, from = project) {
  mkdirSync(dirname(join(from, path)), { recursive: true });
  writeFileSync(join(from, path), content);
}

let chosen: string | undefined;
function icons(options: { system?: FilesSystem; clock?: TestClock; fileIcon?: string } = {}) {
  return new ProjectIcons({
    projects: {
      get: (id) =>
        id === "p"
          ? {
              id,
              name: "Project",
              path: project,
              trust: "ask",
              env: [],
              ...(options.fileIcon !== undefined && {
                repositoryDefaults: { commands: [], icon: options.fileIcon },
              }),
              choices: chosen === undefined ? {} : { icon: chosen },
            }
          : undefined,
    },
    dataDir: join(root, "data"),
    clock: options.clock ?? new TestClock(),
    ...(options.system && { system: options.system }),
  });
}

async function read(params: { types?: string[]; version?: string } = {}) {
  const result = await icons().read({ project: "p", ...params });
  return methods["projects.icon"].result.parse(result).icon;
}

/** The content of the icon given, as the text or bytes a test wrote. */
async function given(params?: { types?: string[] }) {
  const icon = await read(params);
  return icon?.data === undefined ? null : Buffer.from(icon.data, "base64");
}

describe("reading an image's type and size from its bytes", () => {
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 50, 0, 60, 1, 1, 0x11, 0,
  ]);
  const webp = (kind: string, fill: (bytes: Buffer) => void) => {
    const bytes = Buffer.alloc(30);
    bytes.write("RIFF", 0);
    bytes.write("WEBP" + kind, 8);
    fill(bytes);
    return bytes;
  };
  test.each([
    ["PNG", png(64, 32), "image/png", 64, 32],
    ["JPEG", jpeg, "image/jpeg", 60, 50],
    ["ICO, by its largest entry", ico(16, 256, 48), "image/x-icon", 256, 256],
    [
      "extended WebP",
      webp("VP8X", (bytes) => {
        bytes.writeUIntLE(99, 24, 3);
        bytes.writeUIntLE(79, 27, 3);
      }),
      "image/webp",
      100,
      80,
    ],
    [
      "lossless WebP",
      webp("VP8L", (bytes) => bytes.writeUInt32LE(99 | (79 << 14), 21)),
      "image/webp",
      100,
      80,
    ],
    [
      "lossy WebP",
      webp("VP8 ", (bytes) => {
        bytes.writeUInt16LE(100, 26);
        bytes.writeUInt16LE(80, 28);
      }),
      "image/webp",
      100,
      80,
    ],
    ["SVG with a view box", Buffer.from(svg("0 0 10 20")), "image/svg+xml", 10, 20],
    [
      "SVG after a declaration, a comment and a document type",
      Buffer.from(
        '﻿<?xml version="1.0"?>\n<!-- > -->\n<!DOCTYPE svg PUBLIC "a" "b">\n<svg width="12px" height="14">',
      ),
      "image/svg+xml",
      12,
      14,
    ],
  ])("%s", (_name, bytes, type, width, height) => {
    expect(iconImage(bytes)).toEqual({ type, size: { width, height } });
  });

  test("an SVG without a size has none, and anything else is no image", () => {
    expect(iconImage(Buffer.from('<svg width="100%">'))).toEqual({ type: "image/svg+xml" });
    for (const text of ["", "<html><svg></svg></html>", "GIF89a", "<svgs>", "RIFF"])
      expect(iconImage(Buffer.from(text))).toBeUndefined();
  });
});

describe("which icon a project gets", () => {
  test("none without an image in the usual places, and none from dependencies or build output", async () => {
    write("docs/drawing.png", png(128));
    write("node_modules/thing/favicon.png", png(128));
    write("dist/favicon.png", png(128));
    write("packages/node_modules/favicon.png", png(128));
    write("index.html", '<link rel="icon" href="/dist/favicon.png">');
    expect(await read()).toBeNull();
  });

  test("a large square comes before a small one and a wide one, and a far too wide one never", async () => {
    write("logo.png", png(640, 128));
    expect(await read()).toBeNull();
    write("logo.png", png(160, 128));
    expect(await given()).toEqual(png(160, 128));
    write("apps/web/public/favicon.png", png(32));
    expect(await given()).toEqual(png(32));
    write("assets/logo.png", png(16));
    expect(await given()).toEqual(png(16));
    write("public/favicon.png", png(256));
    expect(await given()).toEqual(png(256));
  });

  test("of equal shapes an app icon wins over a favicon, and a favicon over a logo", async () => {
    write("logo.svg", svg("0 0 3 3"));
    expect((await given())?.toString()).toBe(svg("0 0 3 3"));
    write("static/favicon.svg", svg("0 0 2 2"));
    expect((await given())?.toString()).toBe(svg("0 0 2 2"));
    write("public/apple-touch-icon.png", png(180));
    expect(await given()).toEqual(png(180));
  });

  test("the smallest sharp size wins over a huge one", async () => {
    for (const side of [1024, 192, 72]) write(`public/icon-${side}.png`, png(side));
    expect(await given()).toEqual(png(192));
  });

  test("an app of a monorepo gives its icon when the root has none, the web app first", async () => {
    write("apps/admin/public/favicon.svg", svg("0 0 2 2"));
    expect((await given())?.toString()).toBe(svg("0 0 2 2"));
    write("apps/web/src/app/icon.svg", svg("0 0 3 3"));
    expect((await given())?.toString()).toBe(svg("0 0 3 3"));
    write("favicon.svg", svg("0 0 4 4"));
    expect((await given())?.toString()).toBe(svg("0 0 4 4"));
  });

  test("an index page and its manifest lead to images of any name", async () => {
    write("index.html", "<head><link rel='shortcut icon' href='/brand/mark.png?v=2'></head>");
    write("public/brand/mark.png", png(96));
    expect(await given()).toEqual(png(96));
    write(
      "index.html",
      '<link rel=manifest href="/app.json"><link rel="icon" href="https://a.example/x.png">',
    );
    write(
      "public/app.json",
      JSON.stringify({
        icons: [
          null,
          { src: "shapes/mono.png", purpose: "monochrome" },
          { src: "shapes/big.png", sizes: "512x512" },
        ],
      }),
    );
    write("public/shapes/mono.png", png(128));
    write("public/shapes/big.png", png(512));
    expect(await given()).toEqual(png(512));
  });

  test("broken pages, manifests and images are passed over", async () => {
    write("index.html", '<link rel="icon" href="%E0%A4%A"><link rel="icon" href="../../x.png">');
    write("manifest.json", "{");
    write("favicon.png", "not an image");
    write("icon.png", Buffer.concat([png(128), Buffer.alloc(maxIconBytes)]));
    write("app-icon.png", png(100_000));
    mkdirSync(join(project, "logo.png"));
    expect(await read()).toBeNull();
    write("public/favicon.ico", ico(16, 32));
    expect(await given()).toEqual(ico(16, 32));
  });

  test("an image is known by its bytes, whatever its name says", async () => {
    write("favicon.ico", png(128));
    expect((await read())?.type).toBe("image/png");
  });
});

describe("choosing an icon", () => {
  const offered = async (types?: string[]) => {
    const result = await icons().choices({ project: "p", ...(types && { types }) });
    return methods["projects.icons"].result.parse(result).icons;
  };

  test("the pictures are offered once each, the best first", async () => {
    write("public/icon.png", png(128));
    write("logo.svg", svg());
    write("assets/logo.png", png(128));
    write("docs/drawing.png", png(256));
    expect((await offered()).map(({ path }) => path)).toEqual(["public/icon.png", "logo.svg"]);
    expect((await offered(["image/svg+xml"])).map(({ path }) => path)).toEqual(["logo.svg"]);
  });

  test("no more than the limits are offered, and a picture that does not fit is left out", async () => {
    write("icon.png", Buffer.concat([png(128), Buffer.alloc(maxIconBytes - 100)]));
    write("logo.png", Buffer.concat([png(128), Buffer.alloc(1000)]));
    expect((await offered()).map(({ path }) => path)).toEqual(["icon.png"]);
    rmSync(join(project, "icon.png"));
    for (let mark = 1; mark < 20; mark++) write(`public/icon-${mark}.png`, png(128, 128, mark));
    expect(await offered()).toHaveLength(maxIconChoices);
  });

  test("a missing, broken or unsupported choice never shows another picture", async () => {
    write("public/icon.png", png(128));
    write("logo.svg", svg());
    chosen = "logo.svg";
    expect((await given())?.toString()).toBe(svg());
    expect(await given({ types: ["image/png"] })).toBeNull();
    rmSync(join(project, "logo.svg"));
    expect(await given()).toBeNull();
    write("logo.svg", "not a picture");
    expect(await given()).toBeNull();
    expect((await offered()).map(({ path }) => path)).toEqual(["public/icon.png"]);
    write("logo.svg", svg("0 0 3 3"));
    expect((await given())?.toString()).toBe(svg("0 0 3 3"));
    chosen = undefined;
    expect(await given()).toEqual(png(128));
  });

  test("the letter stands for no picture", async () => {
    write("public/icon.png", png(128));
    chosen = letterIcon;
    expect(await read()).toBeNull();
  });

  test("a path that nobody was offered is never read", async () => {
    write("secret.png", png(64), root);
    write("private/drawing.png", png(64));
    write("icon.png", png(128));
    for (const path of ["../secret.png", join(root, "secret.png"), "private/drawing.png"]) {
      chosen = path;
      expect(await given()).toBeNull();
    }
    chosen = undefined;
    expect(await given()).toEqual(png(128));
  });
});

describe("links", () => {
  test("one that leads out of the project is never read, and one that stays inside is", async () => {
    write("secret.png", png(128), root);
    write("folder/favicon.png", png(128), root);
    symlinkSync(join(root, "secret.png"), join(project, "favicon.png"));
    symlinkSync(join(root, "folder"), join(project, "public"));
    symlinkSync(join(root, "folder"), join(project, "apps"));
    write("index.html", '<link rel="icon" href="/../../secret.png">');
    expect(await read()).toBeNull();
    write("docs/mark.png", png(96));
    symlinkSync("docs/mark.png", join(project, "logo.png"));
    expect(await given()).toEqual(png(96));
  });

  test("one into dependencies or the Git folder is not followed", async () => {
    write("node_modules/thing/a.png", png(128));
    write(".git/a.png", png(128));
    symlinkSync("node_modules/thing/a.png", join(project, "logo.png"));
    symlinkSync(".git/a.png", join(project, "icon.png"));
    symlinkSync("node_modules", join(project, "public"));
    write("node_modules/favicon.png", png(128));
    expect(await read()).toBeNull();
  });
});

describe("types and versions", () => {
  test("a client gets the best icon it can draw", async () => {
    write("favicon.svg", svg());
    write("favicon.ico", ico(64));
    write("apps/web/public/icon.png", png(192));
    const drawable = ["image/png", "image/webp", "image/future"];
    expect((await read())?.type).toBe("image/svg+xml");
    expect(await given({ types: drawable })).toEqual(png(192));
    expect(await read({ types: ["image/jpeg"] })).toBeNull();
    expect(await read({ types: [] })).toBeNull();
  });

  test("the bytes come again only when the icon changed", async () => {
    write("favicon.png", png(128));
    const first = await read();
    expect(first?.data).toBeDefined();
    const version = first!.version;
    expect(await read({ version })).toEqual({ version, type: "image/png" });
    write("favicon.png", png(128, 128, 1));
    const second = await read({ version });
    expect(second?.version).not.toBe(version);
    expect(Buffer.from(second!.data!, "base64")).toEqual(png(128, 128, 1));
    rmSync(join(project, "favicon.png"));
    expect(await read({ version })).toBeNull();
  });

  test("an unknown project is refused, and one whose folder is gone has no icon", async () => {
    await expect(icons().read({ project: "other" })).rejects.toMatchObject({ code: "not_found" });
    rmSync(project, { recursive: true });
    expect(await read()).toBeNull();
  });
});

describe("what a search costs", () => {
  test("it reads a bounded number of names and never looks elsewhere", async () => {
    let names = 0;
    const opened: string[] = [];
    const system: FilesSystem = {
      ...systemFiles,
      async openFolder(path) {
        opened.push(path.toString());
        const folder = await systemFiles.openFolder(path);
        return {
          path: folder.path,
          realPath: () => folder.realPath(),
          close: () => folder.close(),
          async *entries() {
            for (let index = 0; index < maxFolderNames * 5; index++) {
              names++;
              yield { name: Buffer.from(`file-${index}`), kind: "file" };
            }
          },
        };
      },
    };
    mkdirSync(join(project, "deep", "public"), { recursive: true });
    expect(await icons({ system }).read({ project: "p" })).toEqual({ icon: null });
    expect(names).toBeLessThanOrEqual((maxFolderNames + 1) * 2);
    expect(new Set(opened)).toEqual(new Set([project]));
  });

  test("few run at once, others wait, and a stuck one times out", async () => {
    const clock = new TestClock();
    const waiting: (() => void)[] = [];
    const system: FilesSystem = {
      ...systemFiles,
      realPath: (path) =>
        new Promise((resolve) => waiting.push(() => resolve(systemFiles.realPath(path)))),
    };
    const source = icons({ system, clock });
    const reads = Array.from({ length: maxRunningIconSearches + 1 }, () =>
      source.read({ project: "p" }).catch((error: unknown) => error),
    );
    await expect.poll(() => waiting.length).toBe(maxRunningIconSearches);
    clock.advance(iconTimeLimitMs);
    const timedOut: unknown = expect.objectContaining({ code: "timed_out" });
    expect(await Promise.all(reads.slice(0, -1))).toEqual(
      Array.from({ length: maxRunningIconSearches }, () => timedOut),
    );
    await expect.poll(() => waiting.length).toBe(maxRunningIconSearches + 1);
    clock.advance(iconTimeLimitMs);
    expect(await reads.at(-1)).toEqual(timedOut);
  });
});

test("the file picks an icon through the usual reader until a personal choice overrides it", async () => {
  const logo = png(96);
  write("public/logo.png", logo);
  write("icon.png", png(128));
  const picked = () => icons({ fileIcon: "public/logo.png" }).read({ project: "p" });
  expect((await picked()).icon?.data).toBe(logo.toString("base64"));
  chosen = letterIcon;
  expect((await picked()).icon).toBeNull();
  chosen = undefined;
  expect((await icons({ fileIcon: "" }).read({ project: "p" })).icon).toBeNull();
  write("public/logo.png", Buffer.alloc(maxIconBytes + 1));
  expect((await picked()).icon).toBeNull();
});
