import { giveFile } from "../ui/give-file";

/** Saves a `data:` URL as a file. */
export function savePicture(name: string, url: string) {
  giveFile(name, pictureBlob(url));
}

export function pictureBlob(url: string) {
  const [head = "", data = ""] = url.split(",", 2);
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const type = head.slice("data:".length, head.indexOf(";"));
  return new Blob([bytes], { type });
}
