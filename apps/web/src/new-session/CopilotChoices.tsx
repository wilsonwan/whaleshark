import { Popover } from "@base-ui/react/popover";
import { preferredContextTier, type CopilotAgents, type ContextTier } from "@whaleshark/protocol";
import { Check, ChevronRight } from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { useSource, type Model } from "../sessions";

export interface CopilotChoice {
  tier?: string | null;
  agent?: string | null;
  project?: string;
  chooseAgent?: (id?: string) => void;
  chooseTier?: (id: string, model: string) => void;
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  ];
  const index = buttons.findIndex((button) => button === document.activeElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : index + (event.key === "ArrowUp" ? -1 : 1);
  buttons[(next + buttons.length) % buttons.length]?.focus();
}

function Panel({
  name,
  children,
  beside = false,
}: {
  name: string;
  children: ReactNode;
  beside?: boolean;
}) {
  return (
    <Popover.Portal>
      <Popover.Positioner
        side={beside ? "right" : "top"}
        align={beside ? "start" : "end"}
        sideOffset={6}
        className="z-50"
      >
        <Popover.Popup
          aria-label={name}
          onKeyDown={navigate}
          className="floating-layer max-h-[var(--available-height)] w-[min(19rem,var(--available-width))] overflow-y-auto rounded-card p-1.5 text-small"
        >
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}

const row =
  "flex w-full items-center justify-between gap-2 rounded-row p-2 text-left wrap-anywhere hover:bg-hover aria-pressed:bg-accent-soft disabled:opacity-60";
export function size(tier: ContextTier) {
  const n = tier.tokens;
  if (n >= 1000000 && n % 1000 === 0) return n / 1000000 + "M";
  return n >= 1000 ? n / 1000 + "K" : String(n);
}
function price(tier: ContextTier) {
  return (
    tier.priceNote ??
    (tier.extraCost
      ? "Each token costs more"
      : tier.extraCost === null
        ? "Price difference unknown"
        : undefined)
  );
}
export function WindowMenu({
  model,
  tier,
  choose,
}: {
  model: Model;
  tier?: ContextTier;
  choose: (id: string) => void;
}) {
  const preferred = preferredContextTier(model);
  return (
    <Popover.Root>
      <Popover.Trigger className={row}>
        Context window {tier && size(tier)}
        <ChevronRight aria-hidden className="size-4" />
      </Popover.Trigger>
      <Panel name="Context window" beside>
        {model.contextTiers?.map((item) => (
          <button
            type="button"
            key={item.id}
            className={row}
            aria-pressed={item.id === tier?.id}
            onClick={() => choose(item.id)}
          >
            <span>
              {size(item)} tokens {preferred?.id === item.id && "· Default"}
              {price(item) && <span className="block text-meta text-muted">{price(item)}</span>}
            </span>
            {tier?.id === item.id && <Check aria-hidden className="size-4" />}
          </button>
        ))}
      </Panel>
    </Popover.Root>
  );
}

export function CopilotAgentsMenu({
  choice,
  session,
  disabled,
  style,
}: {
  choice: CopilotChoice;
  session?: string;
  disabled?: boolean;
  style: string;
}) {
  const source = useSource();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<CopilotAgents>();
  const project = choice.project;
  useEffect(() => {
    if (!project && !session) return;
    let active = true;
    void source.listCopilotAgents(session ? { session } : { project: project! }).then((result) => {
      if (active)
        setList(result.ok ? result.value : { agents: [], message: result.failure.message });
    });
    return () => {
      active = false;
    };
  }, [source, project, session, open]);
  const current = list?.agents.find((item) => item.id === choice.agent);
  const title = current
    ? current.name + " · " + (current.source === "user" ? "Personal" : "Repository")
    : choice.agent
      ? "Custom agent"
      : "Agent";
  if (session)
    return (
      <span title={title} className="max-w-36 truncate text-small text-muted">
        {title}
      </span>
    );
  function pick(id?: string) {
    choice.chooseAgent?.(id);
    setOpen(false);
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className={style}
        disabled={disabled}
        aria-label={"Agent, " + (choice.agent ? title : "Ordinary session")}
      >
        <span className="max-w-32 truncate">{title}</span>
      </Popover.Trigger>
      <Panel name="Agent">
        <button type="button" className={row} aria-pressed={!choice.agent} onClick={() => pick()}>
          Ordinary session
        </button>
        {!list && <p role="status">Loading agents…</p>}
        {list?.agents.map((item) => (
          <button
            type="button"
            className={row}
            key={item.id}
            disabled={!!item.unavailableReason}
            aria-pressed={item.id === choice.agent}
            onClick={() => pick(item.id)}
          >
            <span>
              {item.name} · {item.source === "user" ? "Personal" : "Repository"}
              {item.description && (
                <span className="block text-meta text-muted">{item.description}</span>
              )}
              {item.unavailableReason && (
                <span className="block text-meta">{item.unavailableReason}</span>
              )}
            </span>
            {item.id === choice.agent && <Check className="size-4" aria-hidden />}
          </button>
        ))}
        {list?.message && <p className="p-2 text-meta text-muted">{list.message}</p>}
      </Panel>
    </Popover.Root>
  );
}
