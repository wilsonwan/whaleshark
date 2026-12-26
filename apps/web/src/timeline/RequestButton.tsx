import { Hand } from "lucide-react";
import { createContext, useContext } from "react";
import { Badge } from "../ui/Badge";
import { Revealed } from "../ui/Revealed";

export const ShowRequest = createContext<((id: string) => void) | null>(null);

export function RequestButton({ id, title }: { id: string; title: string }) {
  const show = useContext(ShowRequest);
  const words = (
    <>
      <Hand aria-hidden className="size-3.5 shrink-0 text-appr-badge-fg" />
      <span className="min-w-0 truncate">
        <Revealed text={title} />
      </span>
      <Badge variant="approval" className="shrink-0">
        Waiting for you
      </Badge>
    </>
  );
  const line =
    "flex w-fit max-w-full min-w-0 items-center gap-2 rounded-row py-0.5 text-small text-muted";
  return show ? (
    <button
      type="button"
      aria-label={"Show request: " + title}
      aria-description="Shows the request"
      className={line + " hover:bg-hover hover:text-primary"}
      onClick={() => show(id)}
    >
      {words}
    </button>
  ) : (
    <article className={line}>{words}</article>
  );
}
