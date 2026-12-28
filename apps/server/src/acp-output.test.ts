import { describe, expect, test } from "vite-plus/test";
import { AcpOutput } from "./acp-output.ts";

const token = "sK7dQ2xVb9LmT4wZc1RfY8nHg3PjU6eAoW5tCi0Bv-_";
const starting = (character: string) => character + token.slice(1);
const escaped = (text: string) =>
  Array.from(text, (character) => "\\u00" + character.charCodeAt(0).toString(16)).join("");
const mark = "[secret]";

type Fields = Record<string, unknown>;

function send(output: AcpOutput, update: Fields): Fields {
  const message = {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s", update },
  };
  return (output.incoming(message) as { params: { update: Fields } }).params.update;
}

const tool = (fields: Fields, toolCallId = "t") => ({
  sessionUpdate: "tool_call_update",
  toolCallId,
  ...fields,
});

const chunk = (text: string) => ({
  sessionUpdate: "agent_message_chunk",
  messageId: "m",
  content: { type: "text", text },
});

/** How many characters at the start of the text are the start of the token. */
function shownStart(text: string, whole: string) {
  let length = 0;
  while (length < text.length && text[length] === whole[length]) length++;
  return length;
}

describe("ordinary text that ends as the token starts", () => {
  const endings = [
    ["s", "src/new.ts"],
    ["d", "docs/read.md"],
    ["y", "tools/run.py"],
    ["n", "src/new.ts\\n"],
    ["s", "C:\\work\\files\\"],
    ["s", "\\\\host\\share\\"],
    ["s", "a pattern \\u00"],
    ["s", "a pattern \\u007"],
  ] as const;

  test.each(endings)("a token that starts with %s leaves %s in a tool call", (first, text) => {
    const output = new AcpOutput(starting(first));
    for (const status of ["in_progress", "completed"]) {
      const update = tool({
        status,
        rawInput: { path: text },
        rawOutput: text,
        content: [{ type: "diff", path: text, oldText: null, newText: text }],
      });
      expect(send(output, update)).toEqual(update);
    }
  });

  test.each(endings)("a token that starts with %s leaves %s in an error line", (first, text) => {
    const output = new AcpOutput(starting(first));
    expect(output.stderr("stderr: " + text)).toBe("stderr: " + text);
    expect(output.stderr("stderr: next")).toBe("stderr: next");
  });

  test("seven characters are shown and eight are hidden", () => {
    const at = (length: number) => {
      const output = new AcpOutput(token);
      const text = "key " + token.slice(0, length);
      return [send(output, tool({ rawOutput: text })).rawOutput, output.stderr("stderr: " + text)];
    };
    expect(at(7)).toEqual(["key " + token.slice(0, 7), "stderr: key " + token.slice(0, 7)]);
    expect(at(8)).toEqual([mark, "stderr: "]);
  });

  test("a list of more paths than are remembered stays readable, and so does the reply", () => {
    const output = new AcpOutput(token);
    const rawOutput = Array.from({ length: 3000 }, (_, index) => `src/${index}.ts`);
    expect(send(output, tool({ rawOutput }))).toEqual(tool({ rawOutput }));
    send(output, chunk("The file"));
    expect(send(output, chunk("s")).content).toEqual({ type: "text", text: "" });
    expect(send(output, chunk(" are here")).content).toEqual({ type: "text", text: "s are here" });
  });

  test("separate characters of a list do not add up to the token", () => {
    const output = new AcpOutput(token);
    const rawOutput = Array.from(token).flatMap((character) => [character, "."]);
    for (let n = 0; n < 3; n++)
      expect(send(output, tool({ rawOutput }))).toEqual(tool({ rawOutput }));
  });
});

describe.each([
  ["plain", token],
  ["escaped", escaped(token)],
])("the %s token split at every point", (kind, whole) => {
  const points = Array.from({ length: whole.length - 1 }, (_, index) => index + 1);
  const limit = kind === "plain" ? 7 : 8 * 6 - 1;

  function check(first: unknown, second: unknown, at: number, hidden = mark) {
    expect(second, `the rest after ${at}`).toBe(hidden);
    if (first === hidden || first === "") return;
    expect(first, `the start up to ${at}`).toBe(whole.slice(0, at));
    expect(shownStart(String(first), whole)).toBeLessThanOrEqual(limit);
  }

  test.each(["rawInput", "rawOutput", "content"])("over two updates of %s", (field) => {
    for (const sessionUpdate of ["tool_call", "tool_call_update"])
      for (const at of points) {
        const output = new AcpOutput(token);
        const part = (text: string, more: Fields) => {
          const value =
            field === "content" ? [{ type: "content", content: { type: "text", text } }] : [text];
          const sent = send(output, { ...tool({ [field]: value }), ...more })[field] as unknown[];
          return field === "content"
            ? (sent[0] as { content: { text: string } }).content.text
            : sent[0];
        };
        const first = part(whole.slice(0, at), { sessionUpdate });
        send(output, tool({ [field]: ["other"] }, "another"));
        check(first, part(whole.slice(at), { status: "completed" }), at);
      }
  });

  test("over two strings of one update", () => {
    for (const at of points) {
      const content = [whole.slice(0, at), whole.slice(at)].map((text) => ({ type: "text", text }));
      const sent = send(new AcpOutput(token), tool({ rawOutput: content })).rawOutput;
      const [first, second] = sent as { text: string }[];
      check(first!.text, second!.text, at);
    }
  });

  test("over two completed tool calls", () => {
    for (const at of points) {
      const output = new AcpOutput(token);
      const part = (text: string, id: string) =>
        send(output, tool({ status: "completed", rawOutput: text }, id)).rawOutput;
      check(part(whole.slice(0, at), "one"), part(whole.slice(at), "two"), at);
    }
  });

  test("over a tool call and a message", () => {
    for (const at of points) {
      const output = new AcpOutput(token);
      const first = send(output, tool({ rawOutput: whole.slice(0, at) })).rawOutput;
      const { text } = send(output, chunk(whole.slice(at))).content as { text: string };
      check(first, text, at);
    }
  });

  test("over two lines of stderr", () => {
    for (const at of points) {
      const output = new AcpOutput(token);
      const [first, second] = [whole.slice(0, at), whole.slice(at)].map((text) =>
        output.stderr("stderr: " + text).slice("stderr: ".length),
      );
      check(first, second, at);
    }
  });

  test.each([1, 3, 7, 20])("over pieces of %i characters", (size) => {
    const output = new AcpOutput(token);
    const errors = new AcpOutput(token);
    let shown = "";
    let logged = "";
    for (let at = 0; at < whole.length; at += size) {
      const piece = whole.slice(at, at + size);
      shown += String(send(output, tool({ rawOutput: piece })).rawOutput).replace(mark, "");
      logged += errors
        .stderr("stderr: " + piece)
        .slice("stderr: ".length)
        .replace(mark, "");
    }
    for (const text of [shown, logged]) {
      expect(whole.startsWith(text)).toBe(true);
      expect(text.length).toBeLessThanOrEqual(limit);
    }
  });
});

test("a start of eight or more characters is hidden in the input of a new tool call", () => {
  const update = { ...tool({ rawInput: token.slice(0, 20) }), sessionUpdate: "tool_call" };
  expect(send(new AcpOutput(token), update)).toMatchObject({ rawInput: mark, sensitive: true });
});

test("the rest of the token is hidden after other strings and other updates", () => {
  const output = new AcpOutput(token);
  send(output, tool({ rawInput: { key: token.slice(0, 5), path: "src/new.ts" } }));
  send(output, tool({ rawInput: { path: "src/old.md" } }, "another"));
  expect(send(output, tool({ rawOutput: "ok " + token.slice(5) }, "third")).rawOutput).toBe(mark);
});
