import { expect, test } from "vite-plus/test";
import { checkStep, targetFromConfig, tcpConnect, type CheckDeps } from "./check";
import type { MachineEntry } from "./entry";
import { createServer } from "node:net";

const entry = { id: "0123456789ab", name: "harbor", host: "harbor" } as MachineEntry;
const target = { hostname: "harbor.example", port: 22, proxy: false };

function deps(change: Partial<CheckDeps> = {}): CheckDeps {
  return {
    openssh: async () => ({ ok: true }),
    target: async () => target,
    lookup: async () => ({ address: "192.0.2.1" }),
    connect: async () => "open",
    ...change,
  };
}

test("the config gives the target, and a proxy is noticed", () => {
  expect(
    targetFromConfig("user ada\nhostname harbor.example\nport 2222\nproxyjump none\n"),
  ).toEqual({
    hostname: "harbor.example",
    port: 2222,
    proxy: false,
  });
  expect(targetFromConfig("hostname h\nport 22\nproxyjump gate\n")).toMatchObject({ proxy: true });
  expect(targetFromConfig("hostname h\nport 22\nproxycommand nc %h %p\n")).toMatchObject({
    proxy: true,
  });
  expect(targetFromConfig("port 22\n")).toBe(
    "The SSH configuration for this host could not be read.",
  );
});

test("each step passes, and says so in plain words", async () => {
  expect(await checkStep(entry, "ssh", deps())).toEqual({
    outcome: "passed",
    detail: "OpenSSH is installed on this computer.",
  });
  expect(await checkStep(entry, "address", deps())).toEqual({
    outcome: "passed",
    detail: "Found harbor.example.",
  });
  expect(await checkStep(entry, "port", deps())).toEqual({
    outcome: "passed",
    detail: "harbor.example answers on port 22.",
  });
  expect(
    await checkStep(
      entry,
      "address",
      deps({ target: async () => ({ ...target, hostname: "192.0.2.9" }) }),
    ),
  ).toMatchObject({ outcome: "passed", detail: "192.0.2.9 is an address." });
});

test("a failing step says what fails and what to do", async () => {
  expect(
    await checkStep(
      entry,
      "ssh",
      deps({ openssh: async () => ({ ok: false, message: "No ssh" }) }),
    ),
  ).toMatchObject({
    outcome: "failed",
    detail: "No ssh",
    advice: expect.stringContaining("OpenSSH"),
  });
  expect(
    await checkStep(
      entry,
      "address",
      deps({ lookup: () => Promise.reject(new Error("ENOTFOUND")) }),
    ),
  ).toMatchObject({ outcome: "failed", detail: "Cannot find harbor.example." });
  expect(await checkStep(entry, "port", deps({ connect: async () => "refused" }))).toMatchObject({
    outcome: "failed",
    detail: "harbor.example refuses connections on port 22.",
  });
  expect(await checkStep(entry, "port", deps({ connect: async () => "timeout" }))).toMatchObject({
    outcome: "failed",
    detail: "No answer from harbor.example on port 22.",
  });
  expect(
    await checkStep(entry, "address", deps({ target: async () => "Unreadable" })),
  ).toMatchObject({ outcome: "failed", detail: "Unreadable" });
});

test("a host behind a proxy is not looked up or reached from here", async () => {
  const behind = deps({ target: async () => ({ ...target, proxy: true }) });
  for (const step of ["address", "port"] as const)
    expect(await checkStep(entry, step, behind)).toMatchObject({ outcome: "skipped" });
});

test("a port is open, or refuses", async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as { port: number };
  expect(await tcpConnect("127.0.0.1", port, 2000)).toBe("open");
  server.close();
  await new Promise((resolve) => server.once("close", resolve));
  expect(await tcpConnect("127.0.0.1", port, 2000)).toBe("refused");
});

test("the addresses that the server told are tried too, and each says whether it answers", async () => {
  const ways = [
    { address: "100.101.1.5", port: 22 },
    { address: "192.168.1.5", port: 2222 },
  ];
  const away = deps({
    lookup: () => Promise.reject(new Error("ENOTFOUND")),
    connect: async () => "timeout",
    ways,
    answers: async ({ port }) => port === 22,
  });
  expect(await checkStep(entry, "address", away)).toEqual({
    outcome: "skipped",
    detail: "Cannot find harbor.example. The other ways are tried next.",
  });
  const detail = (tailscale: string) =>
    [
      "No answer from harbor.example on port 22.",
      `Tailscale (100.101.1.5) ${tailscale}`,
      "Local network (192.168.1.5 port 2222) does not answer.",
    ].join("\n");
  expect(await checkStep(entry, "port", away)).toEqual({
    outcome: "passed",
    detail: detail("answers."),
  });
  expect(await checkStep(entry, "port", { ...away, answers: async () => false })).toMatchObject({
    outcome: "failed",
    detail: detail("does not answer."),
  });
});
