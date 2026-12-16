import { useEffectEvent, useLayoutEffect, useState, type ReactNode } from "react";
import { blockViewChange, viewVisit } from "../history/history";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { ReviewBinding, type ReviewWork } from "./review-guard";
import type { projectWork } from "./work";

/**
  Asks before the view changes while the bound pull request's review holds unsubmitted line
  comments. `work` is read at the moment the view would change.
*/
export function ReviewLeaveGuard({
  work,
  children,
}: {
  work: () => ReturnType<typeof projectWork>;
  children: ReactNode;
}) {
  const visit = viewVisit();
  const [binding, bind] = useState<ReviewWork>();
  const [leave, setLeave] = useState<() => void>();
  const pending = useEffectEvent((key: string) => {
    const draft = work().get(key)?.drafts.get("review");
    return draft?.form === "review" && draft.draft.comments.length > 0;
  });
  useLayoutEffect(() => {
    setLeave(undefined);
    if (binding?.visit !== visit) return;
    return blockViewChange((proceed) => {
      if (pending(binding.key)) setLeave(() => proceed);
      else proceed();
    });
  }, [binding, visit]);
  return (
    <>
      <Dialog
        title="Leave with pending review comments?"
        open={!!leave}
        onOpenChange={(open) => {
          if (!open) setLeave(undefined);
        }}
        footer={
          <>
            <Button onClick={() => setLeave(undefined)}>Stay</Button>
            <Button
              onClick={() => {
                setLeave(undefined);
                leave?.();
              }}
            >
              Leave
            </Button>
          </>
        }
      >
        Unsubmitted comments will stay in this window.
      </Dialog>
      <ReviewBinding.Provider value={bind}>{children}</ReviewBinding.Provider>
    </>
  );
}
