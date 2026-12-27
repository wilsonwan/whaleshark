import { describe, expect, test } from "vite-plus/test";
import { classifyFailure } from "./failure";
import { boundedMessage, maxMessageLineCharacters, plainText } from "./text";

const host = "box.example.test";

describe("what a failed ssh means", () => {
  const rows: [string, string, unknown, boolean][] = [
    [
      "host-key-changed",
      "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.",
      { state: "needs-person", reason: "host-key-changed" },
      false,
    ],
    [
      "host-key-unknown",
      "Host key verification failed.",
      { state: "needs-person", reason: "host-key-unknown" },
      false,
    ],
    [
      "host-key-unknown",
      "No ED25519 host key is known for box and you have requested strict checking.",
      { state: "needs-person", reason: "host-key-unknown" },
      false,
    ],
    [
      "auth",
      "alice@box: Permission denied (publickey).",
      { state: "needs-person", reason: "auth", keysOnly: true },
      false,
    ],
    [
      "auth",
      "Received disconnect from 1.2.3.4 port 22:2: Too many authentication failures",
      { state: "needs-person", reason: "auth" },
      false,
    ],
    [
      "cannot-resolve",
      "ssh: Could not resolve hostname box: Name or service not known",
      { state: "unavailable", message: `Cannot find ${host}` },
      true,
    ],
    [
      "connection-refused",
      "ssh: connect to host box port 22: Connection refused",
      { state: "unavailable", message: "Connection refused" },
      true,
    ],
    [
      "connection-timed-out",
      "ssh: connect to host box port 22: Connection timed out",
      { state: "unavailable", message: "Connection timed out" },
      true,
    ],
    [
      "no-route",
      "ssh: connect to host box port 22: No route to host",
      { state: "unavailable", message: "No route to host" },
      true,
    ],
    [
      "network-unreachable",
      "ssh: connect to host box port 22: Network is unreachable",
      { state: "unavailable", message: "Network is unreachable" },
      true,
    ],
    [
      "operation-timed-out",
      "ssh: connect to host box port 22: Operation timed out",
      { state: "unavailable", message: "Operation timed out" },
      true,
    ],
  ];

  test.each(rows)("%s: %s", (classification, stderr, outcome, unreachable) => {
    const result = classifyFailure(stderr, 255, host);
    expect(result.unreachable).toBe(unreachable);
    expect(result.classification).toBe(classification);
    expect(result.outcome).toMatchObject(outcome as object);
  });

  test("the first row that matches decides", () => {
    const stderr = (...lines: string[]) => lines.join("\n");
    expect(
      classifyFailure(
        stderr("Permission denied", "REMOTE HOST IDENTIFICATION HAS CHANGED"),
        255,
        host,
      ).classification,
    ).toBe("host-key-changed");
    expect(
      classifyFailure(stderr("Connection refused", "Permission denied"), 255, host).classification,
    ).toBe("auth");
    expect(
      classifyFailure(stderr("Host key verification failed.", "Permission denied"), 255, host)
        .classification,
    ).toBe("host-key-unknown");
    expect(
      classifyFailure(stderr("Could not resolve hostname x", "Connection refused"), 255, host)
        .classification,
    ).toBe("cannot-resolve");
  });

  test("anything else is unavailable with the last line", () => {
    const result = classifyFailure("warning\n\nKex failed: no matching algorithm\n  \n", 255, host);
    expect(result).toEqual({
      classification: "other",
      outcome: { state: "unavailable", message: "Kex failed: no matching algorithm" },
      unreachable: false,
    });
  });

  test("an empty standard error still gives a message with the exit code", () => {
    expect(classifyFailure("", 7, host).outcome).toEqual({
      state: "unavailable",
      message: "The connection ended before the server answered (exit 7).",
    });
  });

  test("the table applies only to ssh's own failure, exit 255", () => {
    for (const code of [0, 1, 2, 126, null]) {
      expect(classifyFailure("Permission denied", code, host).classification).toBe("other");
    }
  });

  test("a message for a person who must act holds the end of standard error", () => {
    const stderr =
      Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n") +
      "\nPermission denied (publickey).";
    const { outcome } = classifyFailure(stderr, 255, host);
    expect(outcome).toMatchObject({
      message: "line 8\nline 9\nline 10\nline 11\nPermission denied (publickey).",
    });
  });
});

describe("a message from standard error", () => {
  test("cuts each line to 300 characters", () => {
    const line = "x".repeat(maxMessageLineCharacters + 1);
    expect(boundedMessage(line)).toBe("x".repeat(300));
    expect(boundedMessage("y".repeat(600))).toHaveLength(300);
    expect(boundedMessage("𝔸".repeat(301))).toBe("𝔸".repeat(300));
  });

  test("replaces control characters other than the line break with ?", () => {
    expect(boundedMessage("a\u0000b\u001b[31mc\td\re\nf\u007f")).toBe("a?b?[31mc?d\ne\nf?");
    expect(plainText("a\nb\u0007")).toBe("a\nb?");
  });
});

test("a changed key gives its fingerprint before the retained message is shortened", () => {
  const fingerprint = "SHA256:" + "A".repeat(43);
  const warning =
    `REMOTE HOST IDENTIFICATION HAS CHANGED!\nThe fingerprint for the ED25519 key sent by the remote host is\n${fingerprint}.\n` +
    "more\n".repeat(12);
  expect(classifyFailure(warning, 255, host).outcome).toEqual({
    state: "needs-person",
    reason: "host-key-changed",
    message: `The host key of ${host} has changed. Someone may be intercepting the connection, or the computer was reinstalled. Whaleshark will not connect to it.\n${fingerprint}\nIf you know why it changed, check the host and port and remove the old key from your known_hosts file in a terminal, then try again.`,
  });
  expect(classifyFailure(warning, 1, host).classification).toBe("other");
});

test("a connection with pinned host keys says that another computer answered", () => {
  for (const text of [
    "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.",
    "Host key verification failed.",
    "No ED25519 host key is known for whaleshark-1 and you have requested strict checking.",
  ])
    expect(classifyFailure(text, 255, host, "Kiln")).toMatchObject({
      classification: "host-key-changed",
      outcome: {
        reason: "host-key-changed",
        message: expect.stringContaining("Another computer than Kiln answered"),
      },
    });
  expect(
    classifyFailure("ada@box: Permission denied (publickey).", 255, host, "Kiln"),
  ).toMatchObject({ classification: "auth" });
});

test("a computer that offers another way than a key does not count as one that takes keys only", () => {
  const keysOnly = (stderr: string) => {
    const { outcome } = classifyFailure(stderr, 255, host);
    return outcome.state === "needs-person" && outcome.keysOnly === true;
  };
  expect(keysOnly("ada@box: Permission denied (publickey,gssapi-with-mic).")).toBe(true);
  expect(keysOnly("ada@box: Permission denied (publickey,password).")).toBe(false);
  expect(keysOnly("ada@box: Permission denied (publickey,keyboard-interactive).")).toBe(false);
  expect(keysOnly("Permission denied, please try again.")).toBe(false);
  expect(keysOnly("Received disconnect: Too many authentication failures")).toBe(false);
});

test.each([
  ["Connection timed out", host, true],
  ["No route to host", host, true],
  ["Connection timed out during banner exchange", host, false],
  ["Connection refused", host, false],
  ["Network is unreachable", host, false],
  ["Could not resolve hostname box: Name or service not known", host, false],
  ["Could not resolve hostname box.local: Name or service not known", "box.local", true],
])("%s to %s is silence: %s", (printed, to, isSilent) => {
  expect(classifyFailure(`ssh: ${printed}`, 255, to).isSilent ?? false).toBe(isSilent);
});
