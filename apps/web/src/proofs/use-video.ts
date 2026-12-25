import { useEffect, useState } from "react";
import { connectionId, useConnection, useSource } from "../sessions";

type VideoState =
  | { state: "waiting" }
  | { state: "shown"; url: string }
  | { state: "missing"; message: string; retry: () => void };

/** The video of a proof, as an address that lives as long as it shows. */
export function useVideo(session: string, item: string, size: number): VideoState {
  const source = useSource();
  const connection = connectionId(useConnection());
  const [url, setUrl] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const isRead = url !== undefined;
  useEffect(() => {
    if (isRead || connection === null) return;
    const controller = new AbortController();
    void source.readVideo(session, item, size, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      if (outcome.ok) setUrl(URL.createObjectURL(new Blob([outcome.value], { type: "video/mp4" })));
      else if (connectionId(source.getConnection()) === connection)
        setFailure(outcome.failure.message);
    });
    return () => controller.abort();
  }, [source, connection, session, item, size, isRead, attempt]);
  useEffect(() => (url === undefined ? undefined : () => URL.revokeObjectURL(url)), [url]);
  if (url !== undefined) return { state: "shown", url };
  if (failure === undefined) return { state: "waiting" };
  return {
    state: "missing",
    message: failure,
    retry: () => {
      setFailure(undefined);
      setAttempt(attempt + 1);
    },
  };
}
