import { expect, test } from "vite-plus/test";
import { commandFor } from "../apps/server/src/agent-commands.ts";
import { openCodeInput } from "../apps/server/src/opencode-input.ts";
import { withExcerpts } from "../apps/web/src/composer/excerpts.ts";
import { put, wordAt } from "../apps/web/src/composer/offers.ts";

test("OpenCode receives the composer's quote and question as command arguments", () => {
  const name = "git:commit/all";
  const draft = "Check /git this";
  const picked = put(draft, wordAt(draft, 10)!, { kind: "command", name, about: "" });
  const text = withExcerpts(
    [{ kind: "quote", source: "Answer", text: "First" }],
    picked.text,
    "/" + name,
  );
  const command = commandFor(text, [{ name, description: null, hint: null }]);
  expect(openCodeInput("turn", text, [], command)).toEqual({ name, text: "> First\n\nCheck this" });
});
