import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { expect, test } from "vite-plus/test";
import { Visits } from "./page-visits";

const program =
  process.platform === "linux" ? `process ${process.pid} in .*, part of this check` : "not known";

async function visited(mark: string | undefined, sent: string, family = "127.0.0.1") {
  const visits = new Visits();
  visits.expect("all font", mark);
  const server = createServer((socket) => visits.tcp(socket));
  server.listen(0, family);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const connected = once(server, "connection") as Promise<[Socket]>;
  const client = connect(port, "127.0.0.1");
  const [socket] = await connected;
  if (sent) {
    const arrived = once(socket, "data");
    client.write(sent);
    await arrived;
  }
  const from = client.localPort;
  client.destroy();
  socket.destroy();
  server.close();
  return { text: visits.report(), from };
}

test("a visit with the page's mark is said to come from the page", async () => {
  const mark = randomUUID();
  const { text, from } = await visited(mark, `GET /${mark} HTTP/1.1\r\nHost: \u0007\r\n`);
  expect(text).toMatch(/^all font: 1 connections\n/);
  expect(text).toContain(`tcp from 127.0.0.1:${from};`);
  expect(text).toMatch(new RegExp(program));
  expect(text).toContain(`first bytes: "GET /${mark} HTTP/1.1..Host: ...".`);
  expect(text).toContain("It carries the mark of this page, so the page sent it.");
});

test("a visit without the mark, or with nothing sent, is said to be one", async () => {
  const other = (await visited(randomUUID(), "GET / HTTP/1.1")).text;
  expect(other).toContain("It does not carry the mark of this page.");
  const silent = (await visited(randomUUID(), "")).text;
  expect(silent).toContain('first bytes: "". It sent nothing, so it carries no mark.');
  const without = (await visited(undefined, "anything")).text;
  expect(without).toContain("The address of this page has no room for a mark.");
});

test("a long visit is cut, and its mark is still found", async () => {
  const mark = randomUUID();
  const { text } = await visited(mark, "x".repeat(300) + mark);
  expect(text).toContain(`"${"x".repeat(200)}"`);
  expect(text).toContain("so the page sent it");
});

test("a packet over UDP names its program, and when it came", async () => {
  const visits = new Visits();
  visits.expect("header stun-ip", undefined);
  const server = createSocket("udp4");
  server.bind(0, "127.0.0.1");
  await once(server, "listening");
  const client = createSocket("udp4");
  const received = once(server, "message");
  client.send("hello", server.address().port, "127.0.0.1");
  const [data, { address, port }] = await received;
  visits.udp(data, address, port);
  client.close();
  server.close();
  const line = () => visits.report().split("\n")[1];
  expect(line()).toMatch(/, and the page was never shown; udp from 127\.0\.0\.1:\d+;/);
  expect(line()).toMatch(new RegExp(program));
  visits.shownAt = Date.now() + 60_000;
  expect(line()).toMatch(/, \d+ ms before the page was shown;/);
  visits.shownAt = Date.now() - 60_000;
  expect(line()).toMatch(/, \d+ ms after the page was shown;/);
});
