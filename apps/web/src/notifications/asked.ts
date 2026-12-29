import { hideKeys, plainCommandWords } from "@whaleshark/protocol";
import type { ApprovalDetails, Request } from "../requests";
import type { Session, SessionSource } from "../sessions";

/** What a notification says beside its kind. `more` follows the text and is never cut. */
export interface Asked {
  text: string;
  more?: string;
}

const others = (count: number) => (count > 0 ? { more: ` and ${count} more` } : {});

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();

function wanted({ subject, title, asks }: ApprovalDetails): Asked {
  if (asks && (subject.kind !== "command" || asks !== plainCommandWords))
    return { text: oneLine(asks) };
  switch (subject.kind) {
    case "command":
      return { text: `${plainCommandWords} ${subject.command.trim()}` };
    case "edit": {
      const { changes, changesOmitted = 0 } = subject;
      const deletes = !changesOmitted && changes.every(({ change }) => change === "deleted");
      const paths = [...new Set(changes.map(({ path }) => path))];
      return {
        text: `${deletes ? "Delete" : "Edit"}: ${paths[0]}`,
        ...others(paths.length - 1 + changesOmitted),
      };
    }
    case "tool":
      return { text: oneLine(title.includes(subject.name) ? title : `${title} (${subject.name})`) };
  }
}

/** What a session asks when its card is about several files, or nothing when it is about one. */
export function filesAsked({ line }: Session): Asked | undefined {
  if (line?.kind === "request" && line.files !== undefined) return { text: line.text };
}

export function askedBy(request: Request): Asked {
  const { text, more } = said(request);
  return { text: hideKeys(text), ...(more && { more }) };
}

function said(request: Request): Asked {
  switch (request.kind) {
    case "approval":
      return wanted(request);
    case "question": {
      const { questions } = request;
      return { text: oneLine(questions[0].text), ...others(questions.length - 1) };
    }
    case "trust":
      return { text: `Trust this folder: ${request.folder}` };
    case "secret":
      return { text: `Needs a secret: ${oneLine(request.what)}` };
  }
}

/** How a session's last turn ended, in one line, or nothing from a server that does not say. */
export function endedWith({ line }: Session, words?: string): Asked | undefined {
  if (line?.kind !== "answer") return;
  const text = hideKeys(line.text);
  return { text: words === undefined ? text : `${words}: ${text}` };
}

/** Gives nothing when the request cannot be read within `limitMs`. */
export async function readRequest(
  source: Pick<SessionSource, "requestDetails">,
  session: string,
  request: string,
  limitMs: number,
): Promise<Request | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), limitMs);
  });
  const read = source.requestDetails(session, request).then(
    (outcome) => (outcome.ok ? outcome.value : undefined),
    () => undefined,
  );
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}
