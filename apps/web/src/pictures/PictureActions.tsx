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

export function PictureActions({ url, name }: { url?: string; name: string }) {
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
      <IconButton
        label="Save picture"
        icon={<Download />}
        focusableWhenDisabled
        disabled={!url}
        onClick={() => url && savePicture(name, url)}
      />
    </>
  );
}
