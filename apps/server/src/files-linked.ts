import { isAbsolute } from "node:path";
import {
  errorCode,
  isLinkedFilePath,
  linkedFileReadFeature,
  type FilesReadLinkedParams,
  type ItemContent,
} from "@whaleshark/protocol";
import { answerNamesFile } from "@whaleshark/protocol/answer-markdown";
import type { Call } from "./methods.ts";
import type { SessionStore } from "./session-store.ts";
import type { Files } from "./files-methods.ts";
import { pathRefusal, type FileCall } from "./files-call.ts";
import { readOpenedPage } from "./files-read.ts";
import { isInside } from "./folders.ts";
import { MethodError } from "./method-error.ts";

function missing() {
  return new MethodError(errorCode.notFound, "This file is unavailable.");
}

export async function readLinked(
  files: Files,
  items: Pick<SessionStore, "item">,
  params: FilesReadLinkedParams,
  call: Pick<Call, "features" | "canReadFiles">,
) {
  const { session, item, path } = params;
  const authorize = () => {
    if (!call.features?.includes(linkedFileReadFeature) || !call.canReadFiles?.(session))
      throw missing();
    const stored = items.item(session, item);
    if (!stored || stored.open || stored.id !== item) throw missing();
    const answer = JSON.parse(stored.body) as ItemContent;
    if (
      answer.kind !== "agent" ||
      answer.streaming !== false ||
      !isLinkedFilePath(path) ||
      !answerNamesFile(answer.text, path)
    )
      throw missing();
  };
  authorize();
  return files.readLinked(params, authorize);
}

export async function readLinkedFile(
  call: FileCall,
  params: FilesReadLinkedParams,
  dataDir: string,
) {
  const { path } = params;
  if (
    !isAbsolute(path) ||
    !isLinkedFilePath(path) ||
    isInside(path, call.root.toString()) ||
    isInside(path, dataDir) ||
    /^\/(?:proc|sys|dev)\//.test(path)
  )
    throw missing();
  try {
    const encoded = Buffer.from(path);
    for (let i = encoded.indexOf("/", 1); i !== -1; i = encoded.indexOf("/", i + 1)) {
      const part = await call.fs((system) => system.lstat(encoded.subarray(0, i)));
      if (part.kind !== "folder") throw missing();
    }
    const entry = await call.fs((system) => system.lstat(encoded));
    if (entry.kind !== "file") throw missing();
    const file = await call.fs((system) => system.open(encoded));
    try {
      const stat = await call.fs(() => file.stat());
      if (stat.kind !== "file" || !(await call.fs(() => file.realPath())).equals(encoded))
        throw missing();
      return await readOpenedPage(call, file, stat, params);
    } finally {
      await file.close().catch(() => {});
    }
  } catch (error) {
    const refusal = pathRefusal(error, "file");
    throw refusal instanceof MethodError ? refusal : missing();
  }
}
