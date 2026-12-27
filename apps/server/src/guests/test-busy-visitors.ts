import { connect, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test } from "vite-plus/test";
import { ofStrangers } from "./bounds.ts";
import { keptConnections, maxConnections } from "./program/wire.ts";
import { closed, rawGuest } from "./test-guest.ts";
import { serve } from "./test-web.ts";

const fullDoor = ofStrangers.most;

/** How far away a guest is: the time between its connection and its first request. */
export const delays = [0, 40, 120];

/** The status that a browser with this key gets this long after it connected. */
export async function asks(
  port: number,
  { id }: { id: string },
  key: string,
  ms: number,
  address?: string,
): Promise<number | undefined> {
  const { socket, heard } = await rawGuest(port, address);
  await sleep(ms);
  const body = JSON.stringify({ id, key, before: 9 });
  const origin = `127.0.0.1:${port}`;
  socket.write(
    `POST /older HTTP/1.1\r\nHost: ${origin}\r\nOrigin: http://${origin}\r\n` +
      `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n` +
      `Connection: close\r\n\r\n${body}`,
  );
  const late = setTimeout(() => socket.destroy(), 1000);
  await closed(socket);
  clearTimeout(late);
  const status = /^HTTP\/1\.1 (\d+)/.exec(heard())?.[1];
  return status === undefined ? undefined : Number(status);
}

/** The tests of a guest beside each kind of crowd, for guests this many milliseconds away. */
export function testBusyVisitors(away: readonly number[]): void {
  test.for(away)(
    "a guest %i ms away is answered while one visitor sends without end",
    async (ms, context) => {
      const { browser, opened, share } = await serve(context);
      const link = share();
      const { key, port } = await opened(link);
      const { address } = browser();
      const body = Buffer.alloc(1024 * 1024, "a");
      let isBusy = true;
      const upload = async (first: string) => {
        while (isBusy) {
          const { socket } = await rawGuest(port, address);
          socket.write(`${first} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`);
          socket.write(`Content-Length: ${body.length}\r\n\r\n`);
          socket.write(body);
          await Promise.race([closed(socket), sleep(300)]);
          socket.destroy();
          await sleep(20);
        }
      };
      const uploads = ["GET /", "GET /", "POST /open", "POST /"].map(upload);
      await sleep(100);
      for (let round = 0; round < 3; round++)
        expect(
          await Promise.all(Array.from({ length: 5 }, () => asks(port, link, key, ms))),
        ).toEqual(Array(5).fill(200));
      isBusy = false;
      await Promise.all(uploads);
    },
  );

  test.for(away)(
    "a guest %i ms away gets in beside many at its own address",
    async (ms, context) => {
      const { browser, opened, share } = await serve(context);
      const link = share();
      const { key, port } = await opened(link);
      const { address } = browser();
      const others = await Promise.all(Array.from({ length: 40 }, () => rawGuest(port, address)));
      for (let n = 0; n < 5; n++) expect(await asks(port, link, key, ms, address)).toBe(200);
      expect(others.filter(({ socket }) => socket.closed).length).toBeLessThanOrEqual(13);
      for (const { socket } of others) socket.destroy();
    },
  );

  test.for(away)(
    "a guest %i ms away gets in while many connect and hang up",
    { concurrent: false },
    async (ms, context) => {
      const { browser, opened, share } = await serve(context);
      const link = share();
      const { key, port, address } = await opened(link);
      let refused = 0;
      let isBusy = true;
      const calls = Array.from({ length: 20 }, async () => {
        const from = browser().address;
        while (isBusy) {
          const { socket } = await rawGuest(port, from).catch(() => ({ socket: undefined }));
          await sleep(5);
          if (socket?.closed) refused++;
          socket?.destroy();
        }
      });
      await context.expect.poll(() => refused, { timeout: 5000 }).toBeGreaterThan(20);
      for (let n = 0; n < 10; n++) expect(await asks(port, link, key, ms, address)).toBe(200);
      for (let n = 0; n < 5; n++) expect(await asks(port, link, key, ms)).toBe(200);
      isBusy = false;
      await Promise.all(calls);
    },
  );

  test.for(away.flatMap((ms) => [true, false].map((reads) => ({ ms, reads }))))(
    "a new guest $ms ms away gets in while many ask for much, reading it: $reads",
    { timeout: 20_000 },
    async ({ ms, reads }, context) => {
      const { browser, host, opened, share } = await serve(context);
      const link = share();
      const { key, port, address } = await opened(link);
      const ask = `GET /page.mjs HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`.repeat(20);
      const from = Array.from({ length: 12 }, () => browser().address);
      let open: Socket[] = [];
      let isBusy = true;
      const visit = async () => {
        while (isBusy) {
          const visitors = from.map((localAddress) =>
            connect({ port, host: "127.0.0.1", localAddress }),
          );
          open = [...open.filter(({ closed }) => !closed), ...visitors];
          for (const socket of open.splice(0, open.length - 2 * fullDoor)) socket.destroy();
          for (const socket of visitors) {
            socket.on("error", () => {});
            socket.write(ask);
            if (reads) socket.resume();
            else socket.pause();
          }
          const programTookThem = asks(port, link, key, 0, address);
          await Promise.all([sleep(110), programTookThem]);
        }
      };
      const visits = visit();
      const statuses = [];
      const held = [];
      const full = performance.now() + 10_000;
      for (let n = 0; n < 15; n++) {
        while (host.connections < fullDoor - 4 && performance.now() < full) await sleep(5);
        held.push(host.connections);
        statuses.push(await asks(port, link, key, ms));
      }
      isBusy = false;
      await visits;
      for (const socket of open) socket.destroy();
      expect(statuses).toEqual(Array(15).fill(200));
      expect(Math.min(...held)).toBeGreaterThan(maxConnections - keptConnections - from.length);
    },
  );
}
