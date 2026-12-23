/** The bytes of a Debian package with these files, for tests. */
export function debPackage(files: readonly (readonly [name: string, data: Buffer])[]): Buffer {
  const parts = files.flatMap(([name, data]) => [
    Buffer.from(
      `${name.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(data.length).padEnd(10)}\`\n`,
    ),
    data,
    Buffer.from(data.length % 2 ? "\n" : ""),
  ]);
  return Buffer.concat([Buffer.from("!<arch>\n"), ...parts]);
}
