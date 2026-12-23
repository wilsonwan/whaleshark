import { useRef, useState, type ReactNode } from "react";
import type { DesktopLinux, LinuxSetup } from "../desktop";
import { downloadPercent, formatSize } from "../dictation";
import { GuideLink } from "../help";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

/** The installer of WSL and the image of Ubuntu together, rounded up. */
const downloads = 760_000_000;

function progressText(setup: LinuxSetup): string {
  switch (setup.step) {
    case "download":
      return `Downloading WSL from Microsoft: ${downloadPercent(setup.received, setup.total)}% of ${formatSize(setup.total)}`;
    case "permission":
      return "Windows asks for permission. Press Yes there. Turning on WSL then takes a minute or two…";
    case "linux":
      return "Downloading and installing Ubuntu. This can take several minutes…";
    default:
      return "Checking this computer…";
  }
}

function Restart({ linux }: { linux: DesktopLinux }) {
  const [failed, setFailed] = useState(false);
  const restart = async () => {
    setFailed(false);
    setFailed(!(await linux.restartWindows()));
  };
  return (
    <>
      <p>
        Windows has to restart before Linux can run. Save your work in other programs first.
        Whaleshark opens again when you sign in, and goes on by itself.
      </p>
      {failed && (
        <p role="alert" className="text-error">
          Windows did not restart. Restart it from the Start menu.
        </p>
      )}
      <div>
        <Button variant="primary" onClick={() => void restart()}>
          Restart Windows
        </Button>
      </div>
    </>
  );
}

/** Puts Linux on a Windows computer that has none. Nothing happens before the person agrees. */
export function SetUpLinux({
  linux,
  setup,
  children,
}: {
  linux: DesktopLinux;
  setup?: LinuxSetup;
  children?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex flex-col gap-2 text-small [overflow-wrap:anywhere]">
      {setup?.step === "restart" ? (
        <Restart linux={linux} />
      ) : setup?.step === "failed" ? (
        <>
          <p role="alert" className="text-error">
            {setup.message}
          </p>
          <div>
            <Button variant="primary" onClick={() => linux.setUp()}>
              Try again
            </Button>
          </div>
        </>
      ) : setup ? (
        <>
          <p role="status">{progressText(setup)}</p>
          <progress
            className="block w-full"
            aria-label="Setting up Linux"
            max={100}
            value={
              setup.step === "download" ? downloadPercent(setup.received, setup.total) : undefined
            }
          />
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={() => setAsking(true)}>
            Set up Linux on this computer
          </Button>
          {children}
        </div>
      )}
      <GuideLink page="docs/get-started.md">About Linux on Windows</GuideLink>
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        initialFocus={cancel}
        title="Set up Linux on this computer?"
        footer={
          <>
            <Button ref={cancel} onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setAsking(false);
                linux.setUp();
              }}
            >
              Set up Linux
            </Button>
          </>
        }
      >
        <p>
          This turns on WSL, the part of Windows from Microsoft that runs Linux beside your other
          programs, and adds Ubuntu, a Linux system. Your files and programs stay as they are.
        </p>
        <ul className="list-disc pl-5">
          <li>It downloads about {formatSize(downloads)}.</li>
          <li>Windows asks for permission to change this computer.</li>
          <li>Windows may need a restart. Whaleshark asks you first, and goes on afterwards.</li>
        </ul>
        <p>
          The Linux user has no password. Agents run as that user. They can change everything inside
          Ubuntu, and they can reach your Windows files.
        </p>
      </Dialog>
    </div>
  );
}
