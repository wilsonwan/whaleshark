import { type CSSProperties, useEffect, useState } from "react";
import { connectionId } from "../files";
import { useConnection, useSource } from "../sessions";
import { type PictureRef, picturesOf } from "./store";

export type PictureState =
  | { state: "waiting" }
  | { state: "shown"; url: string }
  | { state: "missing"; message: string; retry: () => void };

/** A drawing has no ground of its own. It is made for the white page of a browser. */
export const paperOf = (url: string): CSSProperties | undefined =>
  url.startsWith("data:image/svg+xml;")
    ? { backgroundColor: "white", colorScheme: "light" }
    : undefined;

const waiting: PictureState = { state: "waiting" };

/** The picture, read once `wanted`. One that a lost connection cut off is read again after it. */
export function usePicture(picture: PictureRef, wanted = true): PictureState {
  const source = useSource();
  const connection = connectionId(useConnection());
  const { session, kind, item, id } = picture;
  const pictures = picturesOf(source);
  const [failure, setFailure] = useState<{ of: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = pictures.kept(picture);
  const [shown, setShown] = useState<{ of: string; url: string } | null>(null);
  const known = url ?? (shown?.of === id ? shown.url : undefined);
  const read = known !== undefined;
  useEffect(() => {
    if (!wanted || read || connection === null) return;
    let left = false;
    void pictures.read({ session, kind, item, id }).then((outcome) => {
      if (left) return;
      if (outcome.ok) setShown({ of: id, url: outcome.value });
      else if (connectionId(source.getConnection()) === connection)
        setFailure({ of: id, message: outcome.failure.message });
    });
    return () => {
      left = true;
    };
  }, [pictures, source, connection, session, kind, item, id, wanted, read, attempt]);
  if (read) return { state: "shown", url: known };
  if (failure?.of !== id) return waiting;
  return {
    state: "missing",
    message: failure.message,
    retry: () => {
      setFailure(null);
      setAttempt(attempt + 1);
    },
  };
}
