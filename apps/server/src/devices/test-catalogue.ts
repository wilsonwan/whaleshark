import { createHash } from "node:crypto";
import { serveContent, startLocalServer, type LocalServer } from "../dictation/test-downloads.ts";
import { testZip } from "../test-zip.ts";

interface TestArchive {
  file: string;
  bytes: Buffer;
  os?: string;
  arch?: string;
}

interface TestPackage {
  path: string;
  revision: [number, number, number];
  channel?: number;
  licence?: string;
  archives: TestArchive[];
}

const tag = (name: string, value: string | number | undefined) =>
  value === undefined ? "" : `<${name}>${value}</${name}>`;

export const licences = {
  "android-sdk-license": "Terms and Conditions\n\n1. Use the SDK & be “kind”.",
  "android-sdk-arm-dbt-license": "Terms and Conditions\n\n1. The same for Arm.",
  "android-sdk-preview-license": "Terms of a preview",
};

/** A list as Google writes them. */
export const listOf = (packages: readonly TestPackage[]) =>
  `<?xml version="1.0"?>\n<sdk:sdk-repository xmlns:sdk="http://example.com/03">` +
  Object.entries(licences)
    .map(
      ([id, text]) =>
        `<license id="${id}" type="text">${text.replaceAll("&", "&amp;").replaceAll("“", "&#8220;")}\n</license>`,
    )
    .join("") +
  `<channel id="channel-0">stable</channel><channel id="channel-2">dev</channel>` +
  packages
    .map(({ path, revision, channel = 0, licence = "android-sdk-license", archives }) => {
      const [major, minor, micro] = revision;
      const files = archives.map(({ file, bytes, os, arch }) => {
        const sha1 = createHash("sha1").update(bytes).digest("hex");
        const whole = `${tag("size", bytes.length)}<checksum type="sha1">${sha1}</checksum>${tag("url", file)}`;
        return tag("archive", tag("complete", whole) + tag("host-os", os) + tag("host-arch", arch));
      });
      return (
        `<remotePackage path="${path}"><type-details><api-level>1</api-level></type-details>` +
        tag("revision", tag("major", major) + tag("minor", minor) + tag("micro", micro)) +
        `<uses-license ref="${licence}"/><channelRef ref="channel-${channel}"/>` +
        `${tag("archives", files.join("\n"))}</remotePackage>`
      );
    })
    .join("\n") +
  `</sdk:sdk-repository>`;

const program = (body: string) => Buffer.from(`#!/bin/sh\n${body}\n`);

export const archives = {
  adb: testZip([["platform-tools/adb", program("exit 1"), 0o755]]),
  emulator: testZip([
    ["emulator/", Buffer.alloc(0), 0o755],
    ["emulator/emulator", program("exec sleep 30"), 0o755],
  ]),
  system: testZip(
    [
      ["x86_64/system.img", Buffer.from("the system")],
      ["x86_64/build.prop", Buffer.from("ro.x=1")],
    ],
    { isWide: true },
  ),
};

const base = "/android/repository/";
const systems = `${base}sys-img/google_apis/`;

/** What stands in for Google, with one stable version of each tool for Linux. */
export async function startGoogle(): Promise<LocalServer & { list(isThere: boolean): void }> {
  const server = await startLocalServer();
  const tools = listOf([
    {
      path: "platform-tools",
      revision: [37, 0, 3],
      archives: [{ file: "adb-linux.zip", bytes: archives.adb, os: "linux" }],
    },
    {
      path: "emulator",
      revision: [37, 3, 10],
      archives: [
        { file: "emulator-linux.zip", bytes: archives.emulator, os: "linux", arch: "x64" },
      ],
    },
  ]);
  const images = listOf([
    {
      path: "system-images;android-37.2;google_apis;x86_64",
      revision: [8, 0, 0],
      archives: [{ file: "system.zip", bytes: archives.system }],
    },
    {
      path: "system-images;android-35;google_apis;x86_64",
      revision: [9, 0, 0],
      archives: [{ file: "older.zip", bytes: archives.system }],
    },
  ]);
  const serve = (path: string, bytes: Buffer) =>
    server.route(path, (request, response) => serveContent(bytes, request, response));
  serve(`${systems}sys-img2-3.xml`, Buffer.from(images));
  serve(`${base}adb-linux.zip`, archives.adb);
  serve(`${base}emulator-linux.zip`, archives.emulator);
  serve(`${systems}system.zip`, archives.system);
  serve(`${systems}older.zip`, archives.system);
  const list = (isThere: boolean) =>
    server.route(`${base}repository2-3.xml`, (request, response) =>
      isThere
        ? serveContent(Buffer.from(tools), request, response)
        : void response.writeHead(503).end(),
    );
  list(true);
  return { ...server, list };
}
