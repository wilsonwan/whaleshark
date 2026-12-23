import { expect, test } from "vite-plus/test";
import { meansThisComputer } from "./own-address.ts";

test.each([
  "localhost",
  "LOCALHOST.",
  "a.localhost.",
  "127.0.0.1",
  "127.9.8.7",
  "127.0.0.1.",
  "127.1",
  "2130706433",
  "0x7f.1",
  "0.0.0.0",
  "0",
  "[::1]",
  "[0:0:0:0:0:0:0:1]",
  "[::]",
  "[::ffff:127.0.0.1]",
  "[::ffff:7f00:1]",
  "[::ffff:0.0.0.0]",
])("%s means the computer itself", (host) => {
  expect(meansThisComputer(`https://${host}:8443/mcp`)).toBe(true);
});

test.each(["example.com", "localhost.example.com", "10.0.0.1", "192.168.1.20", "[2001:4860::1]"])(
  "%s means another computer",
  (host) => {
    expect(meansThisComputer(`https://${host}/mcp?at=localhost`)).toBe(false);
  },
);
