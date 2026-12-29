import { ArrowRight } from "lucide-react";
import { RequestCard, type PlacedApproval } from "../requests";
import type { Session } from "../sessions";
import type { RequestItem } from "./model";

export function RequestDock({
  session,
  items,
  waiting,
  selection,
  onNext,
}: {
  session: Session;
  items: readonly RequestItem[];
  waiting: readonly PlacedApproval[];
  selection: { id: string } | null;
  onNext: (id: string) => void;
}) {
  if (session.state !== "needs-you") return null;
  const first = session.request;
  const requests = [
    first,
    ...items
      .filter((item) => item.outcome === "open" && item.seq > first.seq)
      .map(({ request: id, details, time: at, seq }) => ({ id, kind: details.kind, at, seq })),
  ];
  const index = Math.max(
    0,
    requests.findIndex((request) => request.id === selection?.id),
  );
  const selected = requests[index]!;
  const grouped = waiting.some((file) => file.request === selected.id);
  const request = grouped ? first : selected;
  const known = items.find(
    (item) => item.request === request.id && item.seq === request.seq,
  )?.details;
  return (
    <div className="mb-2 flex min-h-0 min-w-0 flex-col">
      <RequestCard
        isAlone={requests.length === 1}
        nextRequest={
          requests.length > 1 && (
            <button
              type="button"
              aria-label={`${index + 1} of ${requests.length} · Next request`}
              className="flex min-h-7 shrink-0 items-center gap-1 self-center mr-2 rounded-row px-2 text-small text-muted hover:bg-hover"
              onClick={() => onNext(requests[(index + 1) % requests.length]!.id)}
            >
              {index + 1} of {requests.length}
              <ArrowRight aria-hidden className="size-3.5" />
            </button>
          )
        }
        key={JSON.stringify([request.id, request.seq])}
        session={session}
        request={request}
        known={known}
        waiting={grouped ? waiting : []}
        reveal={selection?.id === selected.id ? selection : null}
      />
    </div>
  );
}
