import { maxFaviconBytes } from "@whaleshark/protocol";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { expect, test, vi } from "vite-plus/test";
import { Favicons } from "./favicons.ts";

function response(body: Buffer | string, location?: string) {
  const reply = new IncomingMessage(new Socket());
  reply.statusCode = location ? 302 : 200;
  if (location) reply.headers.location = location;
  reply.push(Buffer.from(body));
  reply.push(null);
  return reply;
}

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("shares the lookup and follows one same-site redirect to a raster icon", async () => {
  const get = vi.fn(async (url: URL) =>
    url.pathname === "/favicon.ico" ? response("", "/mark.png") : response(png),
  );
  const icons = new Favicons(get);
  const read = () => icons.read("atlas.example");
  const result = { icon: { type: "image/png", data: png.toString("base64") } };
  expect(await Promise.all([read(), read()])).toEqual([result, result]);
  expect(await read()).toEqual(result);
  expect(get.mock.calls.map(([url]) => url.href)).toEqual([
    "https://atlas.example/favicon.ico",
    "https://atlas.example/mark.png",
  ]);
});

test("only tries the host itself including redirects and icons on its home page", async () => {
  const send = vi.fn(async (url: URL) => {
    if (url.pathname === "/favicon.ico") return response("", "https://127.0.0.1/icon");
    if (url.pathname === "/")
      return response(
        '<link rel="icon" href="//other.example/x"><link rel="icon" href="/icon.svg"><link rel="icon" href="mark.png">',
      );
    return response(png);
  });
  const icons = new Favicons(send);
  for (const host of [
    "localhost",
    "site.local",
    "127.0.0.1",
    "[::1]",
    "site.example:3000",
    "site.example/path",
    "user@site.example",
  ])
    expect(await icons.read(host)).toEqual({ icon: null });
  expect(send).not.toHaveBeenCalled();
  expect((await icons.read("site.example")).icon?.type).toBe("image/png");
  expect(send.mock.calls.map(([url]) => url.href)).toEqual([
    "https://site.example/favicon.ico",
    "https://site.example/",
    "https://site.example/mark.png",
  ]);
});

test("caches misses for invalid, oversized and vector images and failed connections", async () => {
  const huge = Buffer.from(png);
  huge.writeUInt32BE(8192, 16);
  for (const body of [
    "not an icon",
    '<svg width="16" height="16"></svg>',
    huge,
    Buffer.concat([png, Buffer.alloc(maxFaviconBytes)]),
    null,
  ]) {
    const send = vi.fn(async () => {
      if (body === null) throw new Error("offline");
      return response(body);
    });
    const icons = new Favicons(send);
    expect(await icons.read("site.example")).toEqual({ icon: null });
    const count = send.mock.calls.length;
    expect(await icons.read("site.example")).toEqual({ icon: null });
    expect(send).toHaveBeenCalledTimes(count);
  }
});

test("limits simultaneous lookups and the number of sites per minute", async () => {
  const send = vi.fn(async () => response(png));
  const icons = new Favicons(send);
  await Promise.all(Array.from({ length: 15 }, (_, i) => icons.read("a" + i + ".example")));
  expect(send).toHaveBeenCalledTimes(6);
  for (let i = 0; i < 70; i++) await icons.read("b" + i + ".example");
  expect(send).toHaveBeenCalledTimes(60);
});
