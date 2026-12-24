const keptMs = 60_000;

/** Saves a file. The app or the browser asks where, or uses its folder. */
export function giveFile(name: string, content: Blob) {
  const address = URL.createObjectURL(content);
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), keptMs);
}
