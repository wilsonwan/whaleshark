import { inSentence } from "../machines";
import { useSourceState } from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { limited, type ShowOnly } from "./show-only";

/** Says in words what the list is limited to, and ends the limit. */
export function ShownOnly({ only, onClear }: { only: ShowOnly; onClear: () => void }) {
  const machines = useSourceState()?.machines ?? [];
  if (!limited(only)) return null;
  const computers = [...only.computers].map((id) =>
    inSentence(machines.find((machine) => machine.id === id)?.name ?? "another computer"),
  );
  const words = [
    ...only.projects,
    ...computers,
    ...only.agents,
    ...(only.waiting ? ["unread and waiting"] : []),
  ];
  return (
    <div
      role="group"
      aria-label="Sessions shown"
      className="mx-(--sidebar-inset) mb-1.5 flex shrink-0 items-center gap-2 rounded-row bg-fill py-1 pr-1 pl-(--sidebar-pad) text-small text-muted"
    >
      <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">
        Only <Revealed text={words.join(", ")} />
      </span>
      <Button onClick={onClear}>Show all</Button>
    </div>
  );
}
