import { expect, test } from "vite-plus/test";
import { methods } from "./methods.ts";
import { maxPathLength } from "./paths.ts";
import { windowsShellsSchema } from "./windows-shell.ts";

test("only the server reports executable paths", () => {
  const update = methods["settings.update"].params;
  for (const windowsShell of ["auto", "pwsh", "powershell", "git-bash"])
    expect(update.parse({ windowsShell })).toEqual({ windowsShell });
  for (const windowsShell of ["bash", "C:\\bash.exe", "", null, 1])
    expect(update.safeParse({ windowsShell }).success).toBe(false);
  const shells = { pwsh: null, powershell: null, "git-bash": null, effective: null };
  expect(windowsShellsSchema.parse(shells)).toEqual(shells);
  expect(windowsShellsSchema.safeParse({ ...shells, effective: "auto" }).success).toBe(false);
  expect(update.safeParse({ windowsShells: shells }).success).toBe(false);
  expect(
    methods["settings.checkWindowsShells"].params.safeParse({ path: "C:\\Tools" }).success,
  ).toBe(false);
  const file = "C:\\" + "a".repeat(maxPathLength - 3);
  expect(windowsShellsSchema.safeParse({ ...shells, pwsh: file }).success).toBe(true);
  for (const pwsh of ["pwsh.exe", "/bin/pwsh", "\\\\host\\share\\pwsh.exe", "C:\\a\0", file + "b"])
    expect(windowsShellsSchema.safeParse({ ...shells, pwsh }).success).toBe(false);
});
