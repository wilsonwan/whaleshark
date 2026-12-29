import { errorCode, type NewsFile } from "@whaleshark/protocol";
import { MessageSquare } from "lucide-react";
import { useCallback, useMemo, useRef } from "react";
import type { Failure } from "../sessions";
import { Button } from "../ui/Button";
import { DialogCloseButton, DialogFrame } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { type ChatThreads, openerOf, useThread } from "./chat-threads";
import { FileLook } from "./FileLook";
import { ReadError } from "./library-read";

const goneCodes: readonly string[] = [
  errorCode.notFound,
  errorCode.worktreeMissing,
  errorCode.worktreeRemoved,
];
const isGone = ({ code }: Failure) => code !== undefined && goneCodes.includes(code);

/** A file in the folder of a thread as it is now, large, over the chat of the project. */
export function ThreadFileLook({
  chat,
  file: { thread, session, path, mediaType },
  opener,
  onClose,
}: {
  chat: ChatThreads;
  file: NewsFile;
  opener: () => HTMLElement | null;
  onClose: () => void;
}) {
  const { source, machine } = chat;
  const media = useMemo(
    () => ({ session: source.forMachine ? `${machine}/${session}` : session, path }),
    [source, machine, session, path],
  );
  const find = useCallback(async () => {
    const head = await source.readMedia(media, { offset: 0, length: 1 });
    if (!head.ok) throw new ReadError(head.failure);
    const { size, version } = head.value;
    return { kind: "file", path, mediaType, size, version };
  }, [source, media, path, mediaType]);
  const open = openerOf(chat, { id: thread, session }, useThread(thread));
  const isLeaving = useRef(false);
  const popup = useRef<HTMLDivElement>(null);
  const goToThread =
    open &&
    (() => {
      isLeaving.current = true;
      onClose();
      open();
    });
  return (
    <DialogFrame
      open
      onOpenChange={(open) => !open && onClose()}
      ref={popup}
      initialFocus={popup}
      finalFocus={() => !isLeaving.current && (opener() ?? true)}
      className="top-1/2 left-1/2 h-[calc(100dvh-2rem)] w-[min(60rem,calc(100vw-2rem))] -translate-1/2 overflow-hidden"
    >
      <FileLook
        source={source}
        media={media}
        path={path}
        find={find}
        whenFailed={(failure) =>
          isGone(failure) && (
            <>
              <p role="alert">This file is not there any more.</p>
              {goToThread && <Button onClick={goToThread}>Open the thread</Button>}
            </>
          )
        }
      >
        {goToThread && (
          <IconButton label="Open the thread" icon={<MessageSquare />} onClick={goToThread} />
        )}
        <DialogCloseButton />
      </FileLook>
    </DialogFrame>
  );
}
