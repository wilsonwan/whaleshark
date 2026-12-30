import { focusComposer } from "../composer";
import { showFiles } from "../layout";
import { Button } from "../ui/Button";
import { Progress } from "../ui/Progress";
import { Added } from "./AddingLine";
import { useAdder, type AddingReport, type AddingStep } from "./library-add";
import { fileCount } from "./library-words";
import { isAway, useOnDesk, useOnStore, type ThreadDesk } from "./thread-desk";

const were = (count: number) => (count === 1 ? "was" : "were");

const missingWords = ({ missing, total }: Pick<AddingReport, "missing" | "total">) =>
  missing === 0
    ? "Nothing was added."
    : total === 1
      ? "1 file was not added."
      : `${missing} of ${total} files ${were(missing)} not added.`;

/** Opens the files beside the chat, with the focus on their tab. */
function open({ project }: ThreadDesk) {
  showFiles(project);
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>('[data-region="project"] [role="tab"][aria-selected="true"]')
      ?.focus(),
  );
}

function wordsOf(step: AddingStep, report: AddingReport | undefined): string {
  switch (step.kind) {
    case "comparing":
      return "Getting the files ready…";
    case "retry":
      return missingWords({ missing: step.total, total: step.total });
    case "asking":
      return step.taken.length === 1
        ? "1 of these files is here already."
        : `${step.taken.length} of these files are here already.`;
    case "sending":
      return `Adding ${step.at} of ${fileCount(step.total)}`;
    case "paused":
      return `Waiting for the connection. ${step.added} of ${fileCount(step.total)} ${were(step.added)} added.`;
    case "idle":
      return report && (report.missing || report.refusals.length) ? missingWords(report) : "";
  }
}

/**
 * How far the adding of files to the project is, above the message box of the chat while the tab
 * with the files is not on the screen.
 */
export function AddingInChat({ desk, chat }: { desk: ThreadDesk; chat: string }) {
  const { adder, step, report, said } = useAdder(desk.store, desk.mission);
  const hasFiles = useOnDesk(desk, (state) => state.hasFiles);
  const isOff = useOnStore(desk, isAway) ?? false;
  if (hasFiles) return null;
  const words = wordsOf(step, report);
  return (
    <>
      {step.kind === "idle" && <Added said={said} adder={adder} />}
      {words && (
        <div
          role="group"
          aria-label="Files of the project"
          className="flex min-w-0 flex-col gap-1.5 rounded-sheet border border-line-strong bg-fill py-2 pr-2.5 pl-4 text-muted"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <p className="flex min-h-7 min-w-0 flex-1 basis-36 items-center tabular-nums wrap-anywhere">
              {words}
            </p>
            {step.kind !== "comparing" && (
              <span className="flex flex-wrap items-center gap-1">
                {step.kind === "paused" && (
                  <Button size="small" disabled={isOff} focusableWhenDisabled onClick={adder.goOn}>
                    Go on
                  </Button>
                )}
                <Button size="small" onClick={() => open(desk)}>
                  Show
                </Button>
                {(step.kind === "idle" || step.kind === "retry") && (
                  <Button
                    size="small"
                    onClick={() => {
                      if (step.kind === "retry") adder.stop();
                      else adder.dismissReport();
                      focusComposer(chat);
                    }}
                  >
                    Dismiss
                  </Button>
                )}
              </span>
            )}
          </div>
          {step.kind === "sending" && (
            <Progress aria-label="Files added" value={((step.at - 1) / step.total) * 100} />
          )}
        </div>
      )}
    </>
  );
}
