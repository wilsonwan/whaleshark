import { useContext } from "react";
import { MoveToFiles, SessionFolder, openFile } from "../files";
import { picturePath } from "../markdown";
import { useFileActions } from "../sessions";
import { gitPathSchema } from "@whaleshark/protocol";
import type { PictureRef } from "./store";
import { Download } from "lucide-react";
import { CopyButton } from "../ui/CopyButton";
import { IconButton } from "../ui/IconButton";
import { pictureBlob, savePicture } from "./save";

/** The picture of a `data:` URL as a PNG file. */
export async function png(url: string) {
  if (url.startsWith("data:image/png;")) return pictureBlob(url);
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Cannot copy picture"))),
      "image/png",
    ),
  );
}

export function usePictureActions(picture: PictureRef, name: string, close?: () => void) {
  const move = useContext(MoveToFiles);
  const folder = useContext(SessionFolder);
  const raw = picture.kind === "reply" ? picturePath(picture.id) : picture.id;
  const base = folder?.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  const absolute = raw && (/^[a-z]:\//i.test(raw) || raw.startsWith("/"));
  const path = absolute
    ? folder && raw.startsWith(base)
      ? raw.slice(base.length)
      : undefined
    : raw;
  const file =
    picture.kind === "sent"
      ? { source: { attachment: picture.id }, name }
      : path && gitPathSchema.safeParse(path).success
        ? {
            source: { session: picture.session, path },
            name: path.split("/").at(-1)!,
            version: picture.kind === "file" ? picture.item : undefined,
          }
        : undefined;
  return useFileActions(
    file,
    file && "path" in file.source && path
      ? () => {
          close?.();
          if (move) move();
          else openFile(path);
        }
      : undefined,
  );
}

export function PictureActions({
  url,
  name,
  actions,
}: {
  url?: string;
  name: string;
  actions?: ReturnType<typeof usePictureActions>;
}) {
  return (
    <>
      {typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function" && (
        <CopyButton
          what="picture"
          disabled={!url}
          write={() =>
            url
              ? navigator.clipboard.write([new ClipboardItem({ "image/png": png(url) })])
              : undefined
          }
        />
      )}
      {actions?.button}
      {actions?.controls}
      <IconButton
        label="Save picture"
        icon={<Download />}
        focusableWhenDisabled
        disabled={!url}
        onClick={actions?.save ?? (() => url && savePicture(name, url))}
      />
    </>
  );
}
