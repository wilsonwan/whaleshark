import {
  automaticShell,
  installedShellSchema,
  shellLabels,
  shellWarning,
  windowsShellSchema,
  type InstalledShell,
  type WindowsShell,
} from "@whaleshark/protocol";
import { useState } from "react";
import { plainText } from "../git";
import type { Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { useWindowsShellTarget, type SettingsTarget } from "./scope";
import { SettingsGroup, SettingsRow } from "./SettingsGroup";

const help: Record<InstalledShell, string> = {
  pwsh: "Run winget install Microsoft.PowerShell on this computer.",
  powershell: "Restore Windows PowerShell in Windows.",
  "git-bash": "Install Git for Windows with Git Bash.",
};

export function WindowsShellSetting() {
  const target = useWindowsShellTarget();
  if (!target) return null;
  return <ShellChoice key={target.machine} target={target} />;
}

function ShellChoice({ target }: { target: SettingsTarget }) {
  const { source, settings } = target;
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const choice = settings?.windowsShell ?? "auto";
  const shells = settings?.windowsShells;
  const automatic = shells && automaticShell(shells);
  const warning = shells && shellWarning(choice, shells);
  async function run(status: string, request: Promise<Outcome<void>>) {
    setFailure(null);
    setBusy(status);
    const result = await request;
    if (!result.ok) setFailure(plainText(result.failure.message));
    setBusy(null);
  }
  const items = windowsShellSchema.options.map((value: WindowsShell) => {
    const missing = value !== "auto" && shells && !shells[value];
    return {
      value,
      label: shellLabels[value],
      disabled: !!missing,
      ...(missing && { note: "Not installed" }),
    };
  });
  return (
    <SettingsGroup title="Terminals">
      <SettingsRow
        name="Shell"
        description="Applies to new terminals, project commands and worktree setup on this computer."
        control={(id) => (
          <Select
            aria-labelledby={id}
            items={items}
            className="w-52"
            value={choice}
            disabled={!!busy || !shells}
            onValueChange={(windowsShell) =>
              void run("Saving…", source.updateSettings({ windowsShell }))
            }
          />
        )}
        below={() => (
          <div className="flex flex-col gap-1 text-small text-muted wrap-anywhere">
            {warning && (
              <p role="status" className="text-ui">
                {warning}
              </p>
            )}
            {shells ? (
              <>
                <p>
                  {automatic
                    ? "Automatic uses " + shellLabels[automatic] + "."
                    : "Automatic cannot find a shell."}
                </p>
                {installedShellSchema.options.map((name) => (
                  <p key={name}>
                    <span className="font-medium">{shellLabels[name]}</span> —{" "}
                    {shells[name] ?? "Not installed. " + help[name]}
                  </p>
                ))}
              </>
            ) : (
              <p>Could not check installed shells.</p>
            )}
            <div className="mt-1 flex items-center gap-2">
              <Button
                size="small"
                disabled={!!busy}
                onClick={() => void run("Checking…", source.checkWindowsShells())}
              >
                Check again
              </Button>
              {busy && <span role="status">{busy}</span>}
            </div>
          </div>
        )}
        failure={failure}
      />
    </SettingsGroup>
  );
}
