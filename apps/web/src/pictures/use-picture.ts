import { useEffect, useState } from "react";
import { connectionId } from "../files";
import { useConnection, useSource } from "../sessions";
import { type PictureRef, picturesOf } from "./store";

export type PictureState =
  | { state: "waiting" }
  | { state: "shown"; url: string }
  | { state: "missing"; message: string; retry: () => void };

const waiting: PictureState = { state: "waiting" };

/** The picture, read once `wanted`. One that a lost connection cut off is read again after it. */
export function usePicture(picture: PictureRef, wanted = true): PictureState {
  const source = useSource();
  const connection = connectionId(useConnection());
  const { session, item, attachment } = picture;
  const pictures = picturesOf(source);
  const [failure, setFailure] = useState<{ of: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = pictures.kept(picture);
  const [shown, setShown] = useState<{ of: string; url: string } | null>(null);
  const known = url ?? (shown?.of === attachment ? shown.url : undefined);
  const read = known !== undefined;
  useEffect(() => {
    if (!wanted || read || connection === null) return;
    let left = false;
    void pictures.read({ session, item, attachment }).then((outcome) => {
      if (left) return;
      if (outcome.ok) setShown({ of: attachment, url: outcome.value });
      else if (connectionId(source.getConnection()) === connection)
        setFailure({ of: attachment, message: outcome.failure.message });
    });
    return () => {
      left = true;
    };
  }, [pictures, source, connection, session, item, attachment, wanted, read, attempt]);
  if (read) return { state: "shown", url: known };
  if (failure?.of !== attachment) return waiting;
  return {
    state: "missing",
    message: failure.message,
    retry: () => {
      setFailure(null);
      setAttempt(attempt + 1);
    },
  };
}
