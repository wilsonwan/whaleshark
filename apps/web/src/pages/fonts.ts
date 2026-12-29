import type { VisualStyle } from "@whaleshark/protocol";

type Face = VisualStyle["faces"][number];

// A page can only load data URLs, so it needs the bytes of the selected fonts.
const files = {
  "Geist Variable": () =>
    Promise.all([
      import("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline"),
      import("@fontsource-variable/geist/files/geist-latin-ext-wght-normal.woff2?inline"),
    ]),
  "Geist Mono Variable": () =>
    Promise.all([
      import("@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?inline"),
      import("@fontsource-variable/geist-mono/files/geist-mono-latin-ext-wght-normal.woff2?inline"),
    ]),
  "Inter Variable": () =>
    Promise.all([
      import("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?inline"),
      import("@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?inline"),
    ]),
  "JetBrains Mono Variable": () =>
    Promise.all([
      import("@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?inline"),
      import("@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-ext-wght-normal.woff2?inline"),
    ]),
};

/** The faces of the first font a list names, when the app bundles it. */
export async function facesOf(list: string): Promise<Face[]> {
  const first = list.split(",", 1)[0].trim();
  const families = Object.keys(files) as (keyof typeof files)[];
  const family = families.find(
    (name) => first === `"${name}"` || first === `'${name}'` || first === name,
  );
  if (!family) return [];
  const [[latin, extended], { pageRanges }] = await Promise.all([
    files[family](),
    import("../../font-ranges"),
  ]);
  const ranges = pageRanges[family];
  return [
    { family, data: extended.default, range: ranges.extended },
    { family, data: latin.default, range: ranges.latin },
  ];
}
