import { defineRule } from "vite-plus/lint/plugins";
export default defineRule({
  meta: {
    docs: {
      description:
        "Check directive lines for three words and leave the quality of the reason to review.",
    },
    messages: {
      violation:
        "Give a reason of at least three words on the directive line, using ' -- ' for lint suppressions.",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          for (const raw of comment.value.split(/\r?\n/)) {
            const line = raw.replace(/^\s*(?:\*+|\/+)?\s*/u, "");
            const ts = /^@ts-(?:ignore|expect-error|nocheck)\b(.*)/.exec(line);
            if (!ts && !/^(?:ox|es)lint-disable(?:-next-line|-line)?(?:\s|$)/.test(line)) continue;
            const reason = ts ? ts[1] : line.split(" -- ")[1];
            if ((reason?.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) < 3) {
              // Oxlint suppresses reports whose span extends into a blanket disable directive.
              const start = comment.loc.start;
              context.report({ loc: { start, end: start }, messageId: "violation" });
            }
          }
        }
      },
    };
  },
});
