/** Saves a `data:` URL as a file. The app or the browser asks where, or uses its folder. */
export function savePicture(name: string, url: string) {
  const [head = "", data = ""] = url.split(",", 2);
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const type = head.slice("data:".length, head.indexOf(";"));
  const file = URL.createObjectURL(new Blob([bytes], { type }));
  const link = document.createElement("a");
  link.href = file;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(file), 60_000);
}
