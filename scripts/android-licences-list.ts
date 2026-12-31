import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import type { Licence, LicenceList } from "../apps/web/src/licences/list.ts";
import { finishEntries, licenceText, tidy } from "./licences/entries.ts";
import { packageEntry } from "./licences/npm.ts";
import { ownLicence } from "./licences/server.ts";

/** A library on the release runtime classpath, as Gradle found it. */
export interface Library {
  /** `group:artifact:version`. */
  id: string;
  /** The licence and notice files inside it. */
  notices: readonly string[];
}

export interface Project {
  name: string;
  /** Each is a group, a group and its subgroups as `group.*`, or `group:artifact`. */
  artifacts: readonly string[];
  licence: string;
  source: string;
  /** Files in `texts`. Without any, the text comes from the libraries themselves. */
  texts?: readonly string[];
  /** Built into an artifact of another project. */
  inside?: true;
  note?: string;
}

const apache = { licence: "Apache-2.0", texts: ["apache-2.0.txt"] } as const;

export const projects: readonly Project[] = [
  {
    name: "AndroidX",
    artifacts: ["androidx.*"],
    ...apache,
    source: "https://github.com/androidx/androidx",
  },
  {
    name: "AutoValue annotations",
    artifacts: ["com.google.auto.value"],
    ...apache,
    source: "https://github.com/google/auto",
  },
  {
    name: "Checker Framework qualifiers",
    artifacts: ["org.checkerframework"],
    licence: "MIT",
    source: "https://github.com/typetools/checker-framework",
  },
  {
    name: "ConnectBot SSH library",
    artifacts: ["org.connectbot.sshlib"],
    ...apache,
    source: "https://github.com/connectbot/cbssh",
  },
  {
    name: "ConnectBot Terminal",
    artifacts: ["org.connectbot:termlib"],
    ...apache,
    source: "https://github.com/connectbot/termlib",
  },
  {
    name: "Dagger",
    artifacts: ["com.google.dagger"],
    ...apache,
    source: "https://github.com/google/dagger",
  },
  {
    name: "Error Prone annotations",
    artifacts: ["com.google.errorprone"],
    ...apache,
    source: "https://github.com/google/error-prone",
  },
  {
    name: "Gson",
    artifacts: ["com.google.code.gson"],
    ...apache,
    source: "https://github.com/google/gson",
  },
  {
    name: "Guava",
    artifacts: ["com.google.guava"],
    ...apache,
    source: "https://github.com/google/guava",
  },
  {
    name: "J2ObjC annotations",
    artifacts: ["com.google.j2objc"],
    ...apache,
    source: "https://github.com/google/j2objc",
  },
  {
    name: "Jakarta Dependency Injection",
    artifacts: ["jakarta.inject"],
    ...apache,
    source: "https://github.com/jakartaee/inject",
  },
  {
    name: "javax.inject",
    artifacts: ["javax.inject"],
    ...apache,
    source: "https://github.com/javax-inject/javax-inject",
  },
  {
    name: "jBCrypt",
    artifacts: ["org.connectbot:jbcrypt"],
    licence: "ISC",
    source: "https://github.com/kruton/jbcrypt",
    texts: ["jbcrypt.txt"],
  },
  {
    name: "JetBrains annotations",
    artifacts: ["org.jetbrains:annotations"],
    ...apache,
    source: "https://github.com/JetBrains/java-annotations",
  },
  {
    name: "JetBrains Markdown",
    artifacts: ["org.jetbrains:markdown-jvm"],
    ...apache,
    source: "https://github.com/JetBrains/markdown",
  },
  {
    name: "JSpecify",
    artifacts: ["org.jspecify"],
    ...apache,
    source: "https://github.com/jspecify/jspecify",
  },
  {
    name: "JSR 305 annotations",
    artifacts: ["com.google.code.findbugs"],
    ...apache,
    source: "https://code.google.com/archive/p/jsr-305/",
  },
  {
    name: "Kaitai Struct runtime",
    artifacts: ["io.kaitai"],
    licence: "MIT",
    source: "https://github.com/kaitai-io/kaitai_struct_java_runtime",
    texts: ["kaitai-struct.txt"],
  },
  {
    name: "KeccakKotlin",
    artifacts: ["asia.hombre:keccak-jvm"],
    ...apache,
    source: "https://github.com/ronhombre/KeccakKotlin",
  },
  {
    name: "Kotlin",
    artifacts: ["org.jetbrains.kotlin"],
    ...apache,
    source: "https://github.com/JetBrains/kotlin",
  },
  {
    name: "KotlinCrypto",
    artifacts: ["org.kotlincrypto.*"],
    ...apache,
    source: "https://github.com/KotlinCrypto",
  },
  {
    name: "kotlinx",
    artifacts: ["org.jetbrains.kotlinx"],
    ...apache,
    source: "https://github.com/Kotlin",
  },
  {
    name: "KStateMachine",
    artifacts: ["io.github.nsk90"],
    licence: "BSL-1.0",
    source: "https://github.com/KStateMachine/kstatemachine",
    texts: ["kstatemachine.txt"],
  },
  { name: "Ktor", artifacts: ["io.ktor"], ...apache, source: "https://github.com/ktorio/ktor" },
  {
    name: "KyberKotlin",
    artifacts: ["asia.hombre:kyber-jvm"],
    ...apache,
    source: "https://github.com/ronhombre/KyberKotlin",
  },
  {
    name: "libvterm",
    artifacts: ["org.connectbot:termlib"],
    licence: "MIT",
    source: "https://github.com/connectbot/termlib",
    texts: ["libvterm.txt"],
    inside: true,
    note: "Built into ConnectBot Terminal.",
  },
  {
    name: "libyuv",
    artifacts: ["androidx.camera:camera-core"],
    licence: "BSD-3-Clause",
    source: "https://chromium.googlesource.com/libyuv/libyuv/",
    texts: ["libyuv.txt"],
    inside: true,
    note: "Built into AndroidX's camera library.",
  },
  {
    name: "Protocol Buffers",
    artifacts: ["com.google.protobuf"],
    licence: "BSD-3-Clause",
    source: "https://github.com/protocolbuffers/protobuf",
    texts: ["protobuf.txt"],
  },
  {
    name: "SLF4J",
    artifacts: ["org.slf4j"],
    licence: "MIT",
    source: "https://github.com/qos-ch/slf4j",
  },
  {
    name: "Tink",
    artifacts: ["com.google.crypto.tink"],
    ...apache,
    source: "https://github.com/tink-crypto/tink-java",
  },
  {
    name: "ZXing",
    artifacts: ["com.google.zxing"],
    licence: "Apache-2.0",
    texts: ["apache-2.0.txt", "zxing-notice.txt"],
    source: "https://github.com/zxing/zxing",
  },
];

function covers(pattern: string, group: string, artifact: string): boolean {
  if (pattern.includes(":")) return pattern === `${group}:${artifact}`;
  if (!pattern.endsWith(".*")) return pattern === group;
  const parent = pattern.slice(0, -2);
  return group === parent || group.startsWith(`${parent}.`);
}

const words = (text: string) => text.replace(/\s+/g, " ").trim();

const isApache = (text: string) => words(text).startsWith("Apache License Version 2.0");

/** Groups the libraries by project. Throws when a project and the classpath do not match. */
export function libraryEntries(
  libraries: readonly Library[],
  known: readonly Project[] = projects,
): Licence[] {
  const found = new Map<Project, Library[]>();
  const problems: string[] = [];
  for (const library of libraries) {
    const [group = "", artifact = ""] = library.id.split(":");
    const matching = known.filter(({ artifacts }) =>
      artifacts.some((pattern) => covers(pattern, group, artifact)),
    );
    const owners = matching.filter(({ inside }) => !inside);
    if (owners.length !== 1)
      problems.push(`${library.id} is in ${owners.length} projects of the list, not in one`);
    for (const project of matching) found.set(project, [...(found.get(project) ?? []), library]);
  }
  for (const { name } of known.filter((project) => !found.has(project)))
    problems.push(`${name} matches nothing on the classpath`);
  if (problems.length > 0)
    throw new Error(`The licence list does not match the app:\n${problems.join("\n")}`);
  return [...found].map(([project, members]) => entryOf(project, members));
}

function entryOf(project: Project, members: readonly Library[]): Licence {
  const { name, licence, source, texts = [], inside, note } = project;
  const held = texts.map(licenceText);
  if (!inside)
    for (const notice of members.flatMap(({ notices }) => notices.map(tidy)))
      if (
        !held.some((text) => words(text) === words(notice) || (isApache(text) && isApache(notice)))
      )
        held.push(notice);
  const versions = new Set(members.map(({ id }) => id.split(":")[2]!));
  const [version] = versions;
  return {
    name,
    ...(versions.size === 1 && !inside && { version }),
    licence,
    places: [],
    source,
    covers: [...new Set(members.map(({ id }) => id))].sort(),
    ...(note !== undefined && { note }),
    text: held.join("\n\n"),
  };
}

/** The icons the app draws converted copies of, from the web app's packages. */
function iconEntries(checkout: string): Licence[] {
  const { resolve } = createRequire(join(checkout, "apps/web/package.json"));
  return [
    ["Lucide icons", "lucide-react"],
    ["LobeHub icons", "@lobehub/icons-static-svg"],
  ].map(([name, from]) => {
    const { version, ...entry } = packageEntry(dirname(resolve(`${from}/package.json`)), []);
    return {
      ...entry,
      name: name!,
      version,
      covers: [`${from} ${version}`],
      note: "The app draws converted copies of some of these icons.",
    };
  });
}

export function androidList(checkout: string, libraries: readonly Library[]): LicenceList {
  return {
    own: ownLicence(checkout),
    entries: finishEntries([
      ...libraryEntries(libraries),
      ...iconEntries(checkout),
      packageEntry(join(checkout, "apps/web/node_modules/pdfjs-dist"), []),
    ]),
  };
}
