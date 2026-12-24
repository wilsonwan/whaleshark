import { CircleCheck, CircleDashed, CircleMinus, CircleX, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useMachines, useMachinesStore } from "../machines/context";
import { checkSteps, type CheckStep } from "../machines/interface";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { checkLog, runCheck, stepsFor, type Step, type StepState } from "./check";
import { UpdateHere } from "./ServerUpdate";
import { useDesktop } from "./setup-context";

const icons: Record<StepState["outcome"], React.ReactNode> = {
  waiting: <CircleDashed className="text-subtle" />,
  checking: <LoaderCircle className="animate-spin text-muted" />,
  "not-checked": <CircleDashed className="text-subtle" />,
  passed: <CircleCheck className="text-done" />,
  failed: <CircleX className="text-error" />,
  skipped: <CircleMinus className="text-muted" />,
};

const outcomeNames: Record<StepState["outcome"], string> = {
  waiting: "Waiting",
  checking: "Checking",
  "not-checked": "Not checked",
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
};

/** Checks each step of a connection in turn, and says which one fails and what to do. */
export function ConnectionHelp({
  machine: id,
  open,
  onOpenChange,
}: {
  machine: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const store = useMachinesStore();
  const { machines } = useMachines();
  const { app } = useDesktop();
  const machine = machines.find((row) => row.id === id);
  const [steps, setSteps] = useState<Step[]>([]);
  const [running, setRunning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    const target = store?.get().machines.find((row) => row.id === id);
    if (!open || !store || !target) return;
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      setCopied(false);
      setRunning(true);
      return runCheck(store, target, setSteps, controller.signal).finally(() => {
        if (!controller.signal.aborted) setRunning(false);
      });
    });
    return () => controller.abort();
  }, [open, store, id, round]);

  if (!machine) return null;
  const shown = steps.length ? steps : stepsFor(machine);
  const failed = shown.find((step) => step.state.outcome === "failed");
  const message =
    !running && failed && "message" in machine.state && !checkSteps.includes(failed.id as CheckStep)
      ? machine.state.message
      : null;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Check the connection to ${machine.name}`}
      footer={
        <>
          <Button
            disabled={running}
            onClick={() => {
              void navigator.clipboard
                ?.writeText(checkLog(machine, shown, app?.version ?? "unknown", new Date()))
                .then(() => setCopied(true));
            }}
          >
            {copied ? "Copied" : "Copy log"}
          </Button>
          <Button
            variant="primary"
            disabled={running}
            onClick={() => setRound((count) => count + 1)}
          >
            Check again
          </Button>
        </>
      }
    >
      <p className="mb-3 text-muted">
        {running
          ? "Checking each step in turn…"
          : failed
            ? `The step that fails: ${failed.label}.`
            : shown.every((step) => step.state.outcome === "passed")
              ? "Every step passed. The connection works."
              : "No step failed."}
      </p>
      <ol aria-label="Steps" className="flex flex-col gap-2">
        {shown.map((step) => (
          <li
            key={step.id}
            aria-label={`${step.label}: ${outcomeNames[step.state.outcome]}`}
            className={cx(
              "flex gap-2.5 rounded-row px-2 py-1.5",
              step.state.outcome === "failed" && "bg-fill-strong",
            )}
          >
            <span aria-hidden className="mt-0.5 flex shrink-0 [&_svg]:size-4">
              {icons[step.state.outcome]}
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span
                className={cx(
                  "text-ui",
                  step.state.outcome === "not-checked" || step.state.outcome === "waiting"
                    ? "text-muted"
                    : "text-primary",
                )}
              >
                {step.label}
              </span>
              {"detail" in step.state && (
                <span className="text-small text-muted [overflow-wrap:anywhere]">
                  <Revealed text={step.state.detail} />
                </span>
              )}
              {step === failed && message && (
                <span className="text-small whitespace-pre-line text-muted [overflow-wrap:anywhere]">
                  <Revealed text={message} />
                </span>
              )}
              {step.state.outcome === "failed" && (
                <span className="text-small font-medium text-primary">{step.state.advice}</span>
              )}
              {step === failed && !running && (
                <UpdateHere machine={machine.id} updated={() => setRound((count) => count + 1)} />
              )}
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-small text-muted">
        The log holds the steps, the host and the port. It holds no key, password or message text.
      </p>
    </Dialog>
  );
}
