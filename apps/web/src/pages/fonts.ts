import type { VisualStyle } from "@whaleshark/protocol";

type Face = VisualStyle["faces"][number];

/*
  A page can load nothing, so the app hands it the bytes of the fonts it bundles. Fontsource
  lists the characters each file holds next to the files.
*/
const files = {
  "Geist Variable": () =>
    Promise.all([
      import("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline"),
      import("@fontsource-variable/geist/files/geist-latin-ext-wght-normal.woff2?inline"),
      import("@fontsource-variable/geist/unicode.json"),
    ]),
  "Geist Mono Variable": () =>
    Promise.all([
      import("@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?inline"),
      import("@fontsource-variable/geist-mono/files/geist-mono-latin-ext-wght-normal.woff2?inline"),
      import("@fontsource-variable/geist-mono/unicode.json"),
    ]),
  "Inter Variable": () =>
    Promise.all([
      import("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline"),
      import("@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?inline"),
      import("@fontsource-variable/inter/unicode.json"),
    ]),
  "JetBrains Mono Variable": () =>
    Promise.all([
      import("@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?inline"),
      import("@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-ext-wght-normal.woff2?inline"),
      import("@fontsource-variable/jetbrains-mono/unicode.json"),
    ]),
};

/** The faces of the first font a list names, when the app bundles it. */
export async function facesOf(list: string): Promise<Face[]> {
  const family = Object.keys(files).find((name) => list.trimStart().startsWith(`"${name}"`));
  if (!family) return [];
  const [latin, extended, { default: unicode }] = await files[family as keyof typeof files]();
  return [
    { family, data: extended.default, range: unicode["latin-ext"] },
    { family, data: latin.default, range: unicode.latin },
  ];
}
