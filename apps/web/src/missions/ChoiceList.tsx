import { Search } from "lucide-react";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { Row } from "../ui/Row";

export interface ChoiceRow {
  key: string;
  icon: ReactNode;
  title: string;
  detail?: string;
  end?: string | undefined;
  disabled?: boolean;
  onChoose: () => void;
}

/** A search field over the rows that it finds. The arrow keys go through them. */
export function ChoiceList({
  label,
  text,
  onText,
  chooseOnEmpty = false,
  beside,
  rows,
  children,
}: {
  /** Names the rows, and says in the empty field what can be searched. */
  label: string;
  text: string;
  onText: (text: string) => void;
  /** Whether Enter picks the first row even before a search. */
  chooseOnEmpty?: boolean;
  /** Stands at the end of the search field. */
  beside?: ReactNode;
  rows: readonly ChoiceRow[];
  /** Stands below the rows. The arrow keys also reach the buttons there inside a `data-choice`. */
  children?: ReactNode;
}) {
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && event.target === field.current) {
      event.preventDefault();
      if (chooseOnEmpty || text.trim())
        list.current?.querySelector<HTMLElement>("button:not(:disabled)")?.click();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const stops = [
      field.current!,
      ...event.currentTarget.querySelectorAll<HTMLElement>("[data-choice] button:not(:disabled)"),
    ];
    const at = stops.indexOf(event.target as HTMLElement);
    if (at === -1) return;
    event.preventDefault();
    stops[at + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  }

  return (
    <div className="flex min-h-0 flex-col gap-1.5" onKeyDown={onKeyDown}>
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted"
          />
          <Input
            ref={field}
            aria-label={label}
            placeholder={label}
            autoComplete="off"
            spellCheck={false}
            className="pl-8"
            value={text}
            onChange={(event) => onText(event.target.value)}
          />
        </div>
        {beside}
      </div>
      <div className="flex max-h-72 min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain">
        {rows.length > 0 && (
          <ul ref={list} data-choice aria-label={label} className="flex flex-col">
            {rows.map(({ key, icon, title, detail, end, disabled, onChoose }) => (
              <li key={key}>
                <Row
                  icon={icon}
                  title={<Revealed text={title} />}
                  detail={detail && <Revealed text={detail} />}
                  end={end}
                  disabled={disabled}
                  onClick={onChoose}
                />
              </li>
            ))}
          </ul>
        )}
        {children}
      </div>
    </div>
  );
}
