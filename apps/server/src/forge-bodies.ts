import { forgeCommentFooter, forgeCommentText } from "@whaleshark/protocol";
import type { ForgeComment, ForgeIssue, Result } from "@whaleshark/protocol";
import type { UnlinkedPullFull } from "./forge.ts";

export function withFooter(value: string) {
  const text = forgeCommentText(value);
  return text.trim() ? text + "\n\n" + forgeCommentFooter : forgeCommentFooter;
}

export function hasFooter(value: string) {
  return forgeCommentText(value) !== value;
}

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const bodyLimit = 2 * 1024 * 1024;
const resultLimit = 4 * 1024 * 1024;
const repositorySessionAndCursorBytes = 16 * 1024;

export async function fillBodies(
  result: ForgeIssue | UnlinkedPullFull | Result<"forge.comments">,
  load: (ids: string[]) => Promise<Pick<ForgeComment, "body" | "cut" | "fromApp">[]>,
  reviews: Pick<ForgeComment, "id" | "body" | "cut" | "fromApp">[] = [],
) {
  let space = resultLimit - repositorySessionAndCursorBytes - size(result);
  if ("threads" in result) {
    while (space < 0 && result.threads.length) {
      space += size(result.threads.pop());
      result.threadsMore = true;
    }
  }
  const conversation = "commentPage" in result ? result.commentPage : result;
  const comments =
    "threads" in result
      ? [...result.threads.flatMap((t) => t.comments), ...reviews, ...conversation.items]
      : conversation.items;
  const own = "body" in result ? size(result.body) : 0;
  let remaining = bodyLimit - own - 2 * comments.length;
  space -= comments.length;
  for (
    let i = 0;
    i < comments.length && remaining > 0 && space >= 10 * (size({ fromApp: false }) - 1);
    i += 10
  ) {
    const batch = comments.slice(i, i + 10);
    const bodies = await load(batch.map((c) => c.id));
    for (const [index, comment] of batch.entries()) {
      const { fromApp } = bodies[index]!;
      if (fromApp !== undefined) {
        comment.fromApp = fromApp;
        space -= size({ fromApp }) - 1;
      }
    }
    remaining = Math.min(remaining, space);
    for (const [index, comment] of batch.entries()) {
      const { body, cut } = bodies[index]!;
      const bytes = size(body) - 2;
      if (bytes <= remaining) {
        comment.body = body;
        comment.cut = cut;
        remaining -= bytes;
        space -= bytes;
      } else {
        let length = 0;
        for (const point of body) {
          const bytes = size(point) - 2;
          if (++length > 500) break;
          if (bytes > remaining) return;
          comment.body += point;
          remaining -= bytes;
          space -= bytes;
        }
      }
    }
  }
}
