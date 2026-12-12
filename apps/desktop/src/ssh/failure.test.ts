import { describe, expect, test } from "vite-plus/test";
import { classifyFailure, failureRows } from "./failure";
import { boundedMessage, lastLine, maxMessageLineCharacters, plainText } from "./text";

const host = "box.example.test";

describe("what a failed ssh means", () => {
  const rows: [string, string, unknown][] = [
    [
      "host-key-changed",
      "@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.",
      { state: "needs-person", reason: "host-key-changed" },
    ],
    [
      "host-key-unknown",
      "Host key verification failed.",
      { state: "needs-person", reason: "host-key-unknown" },
    ],
    [
      "host-key-unknown",
      "No ED25519 host key is known for box and you have requested strict checking.",
      { state: "needs-person", reason: "host-key-unknown" },
    ],
    [
      "auth",
      "alice@box: Permission denied (publickey).",
      { state: "needs-person", reason: "auth" },
    ],
    [
      "auth",
      "Received disconnect from 1.2.3.4 port 22:2: Too many authentication failures",
      { state: "needs-person", reason: "auth" },
    ],
    [
      "cannot-resolve",
      "ssh: Could not resolve hostname box: Name or service not known",
      { state: "unavailable", message: `Cannot find ${host}` },
    ],
    [
      "connection-refused",
      "ssh: connect to host box port 22: Connection refused",
      { state: "unavailable", message: "Connection refused" },
    ],
    [
      "connection-timed-out",
      "ssh: connect to host box port 22: Connection timed out",
      { state: "unavailable", message: "Connection timed out" },
    ],
    [
      "no-route",
      "ssh: connect to host box port 22: No route to host",
      { state: "unavailable", message: "No route to host" },
    ],
    [
      "network-unreachable",
      "ssh: connect to host box port 22: Network is unreachable",
      { state: "unavailable", message: "Network is unreachable" },
    ],
    [
      "operation-timed-out",
      "ssh: connect to host box port 22: Operation timed out",
      { state: "unavailable", message: "Operation timed out" },
    ],
  ];

  test.each(rows)("%s: %s", (classification, stderr, outcome) => {
    const result = classifyFailure(stderr, 255, host);
    expect(result.classification).toBe(classification);
    expect(result.outcome).toMatchObject(outcome as object);
  });

  test("the rows are the issue's, in its order", () => {
    expect(failureRows.map((row) => row.classification)).toEqual([
      "host-key-changed",
      "host-key-unknown",
      "auth",
      "cannot-resolve",
      "connection-refused",
      "connection-timed-out",
      "no-route",
      "network-unreachable",
      "operation-timed-out",
    ]);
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
    const result = classifyFailure("warning\nKex failed: no matching algorithm\n", 255, host);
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

  test("only a refused or lost route is unreachable, which is what a tailnet hint follows", () => {
    expect(classifyFailure("Could not resolve hostname", 255, host).unreachable).toBe(true);
    expect(classifyFailure("Connection refused", 255, host).unreachable).toBe(true);
    expect(classifyFailure("Permission denied", 255, host).unreachable).toBe(false);
    expect(classifyFailure("odd", 255, host).unreachable).toBe(false);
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
  test("holds at most the last 5 lines", () => {
    expect(boundedMessage("1\n2\n3\n4\n5\n6\n7")).toBe("3\n4\n5\n6\n7");
    expect(boundedMessage("1\n2\n3\n4\n5")).toBe("1\n2\n3\n4\n5");
  });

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

  test("drops blank lines and gives the last line alone", () => {
    expect(boundedMessage("a\n\n  \nb\n\n")).toBe("a\nb");
    expect(lastLine("a\nb\n\n")).toBe("b");
    expect(lastLine("")).toBe("");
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
    message: `The host key of ${host} has changed. Someone may be intercepting the connection, or the machine was reinstalled. Whaleshark will not connect to it.\n${fingerprint}\nIf you know why it changed, check the host and port and remove the old key from your known_hosts file in a terminal, then try again.`,
  });
  expect(classifyFailure(warning, 1, host).classification).toBe("other");
});
