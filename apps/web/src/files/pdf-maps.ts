const maps = import.meta.glob<string>("./*.bcmap", {
  base: "../../node_modules/pdfjs-dist/cmaps",
  query: "?url&inline",
  import: "default",
  eager: true,
});

export function characterMap(filename: string) {
  const url = maps["./" + filename];
  if (!url) throw new Error("Unknown PDF character map");
  return Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
}
