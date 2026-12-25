import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { goModulesPath, type GoModule } from "./licences/go-modules.ts";
import { tidy } from "./licences/entries.ts";
import { buildTags, runGo } from "./guest-way-build.ts";
import { goProcessors, readGoToolchain, type Go } from "./guest-way-toolchain.ts";

const noticeFile = /^(?:LICEN[CS]E|COPYING|NOTICE)(?:[.-].*)?$/i;

/** The name of a licence by words that only its text has. */
export function licenceName(text: string): string {
  const words = text.replace(/\s+/g, " ");
  if (words.includes("Apache License") && words.includes("Version 2.0")) return "Apache-2.0";
  if (words.includes("Permission is hereby granted, free of charge")) return "MIT";
  if (/Permission to use, copy, modify, and(?:\/or)? distribute this software/.test(words))
    return "ISC";
  if (words.includes("Redistribution and use in source and binary forms"))
    return /Neither the names? /.test(words) ? "BSD-3-Clause" : "BSD-2-Clause";
  throw new Error(`No licence is known by this text:\n${text.slice(0, 200)}`);
}

interface Package {
  folder: string;
  module: string;
  version: string;
  root: string;
}

/** The notices in the folders of a module that the program takes something from. */
function noticesOf(packages: readonly Package[]): string[] {
  const found = new Map<string, string>();
  for (const { folder, root } of packages)
    for (let at = folder; ; at = dirname(at)) {
      for (const name of readdirSync(at).filter((each) => noticeFile.test(each)))
        found.set(relative(root, join(at, name)), tidy(readFileSync(join(at, name), "utf8")));
      if (at === root) break;
    }
  const names = [...found.keys()].sort(
    (a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1),
  );
  const texts = names.map((name) => found.get(name)!);
  return texts.filter((text, index) => texts.indexOf(text) === index);
}

/** Every module that is in the program for any processor, with its licences, and Go itself. */
export function shippedModules(go: Go): GoModule[] {
  const tags = buildTags(go);
  const format =
    "{{with .Module}}{{if not .Main}}{{$.Dir}}\t{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}";
  const lines = Object.values(goProcessors).flatMap((processor) =>
    runGo(go, ["list", "-deps", "-tags", tags, "-f", format, "."], { GOARCH: processor }).split(
      "\n",
    ),
  );
  const modules = new Map<string, Package[]>();
  for (const line of new Set(lines.filter(Boolean))) {
    const [folder, module, version, root] = line.split("\t") as [string, string, string, string];
    modules.set(module, [...(modules.get(module) ?? []), { folder, module, version, root }]);
  }
  const entries = [...modules].map(([name, packages]) => {
    const notices = noticesOf(packages);
    if (notices.length === 0) throw new Error(`${name} has no licence`);
    return {
      name,
      version: packages[0]!.version.replace(/^v/, ""),
      licence: [...new Set(notices.map(licenceName))].join(" AND "),
      text: notices.join("\n\n"),
    };
  });
  const own = tidy(readFileSync(join(go.root, "LICENSE"), "utf8"));
  entries.push({
    name: "Go",
    version: readGoToolchain().version,
    licence: licenceName(own),
    text: own,
  });
  return entries.sort((a, b) => (a.name < b.name ? -1 : 1));
}

const written = (modules: readonly GoModule[]) => `${JSON.stringify(modules, null, 2)}\n`;

export function writeLicences(go: Go): void {
  writeFileSync(goModulesPath, written(shippedModules(go)));
}

export function checkLicences(go: Go): void {
  if (readFileSync(goModulesPath, "utf8") !== written(shippedModules(go)))
    throw new Error(
      "The licences of the way for guests are not those of its modules. Run pnpm way licences.",
    );
}
