import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { ChevronsRight, X } from "lucide-react";
import { Activity, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";
import { IconButton } from "./IconButton";
import { Mark, Marked } from "./Mark";
import { Menu, MenuItem } from "./Menu";
import { useFittingTabs } from "./useFittingTabs";

type CountTone = "asks" | "accent";

const countColors: Record<CountTone, string> = {
  asks: "text-highlight-icon",
  accent: "text-working",
};

export interface TabItem<Value extends string> {
  value: Value;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  panel?: ReactNode;
  name?: string;
  /** What is counted on the tab. It shows whole beside the label, and `name` says it in words. */
  count?: { number: number; tone: CountTone } | undefined;
  after?: ReactNode;
  /** Gives the tab a button that closes it. */
  close?: { label: string; onClose: () => void };
  /** Shown on hover. */
  title?: string;
  /** Whether what the panel holds is kept, hidden, while another tab is chosen. It may change. */
  isKept?: boolean;
  /** Drag and drop handlers for the tab. */
  drag?: Pick<
    HTMLAttributes<HTMLElement>,
    "draggable" | "onDragStart" | "onDragOver" | "onDrop" | "onDragEnd"
  >;
  /** Handlers that open a menu of the tab. */
  menu?: Pick<HTMLAttributes<HTMLElement>, "onContextMenu" | "onKeyDown">;
}

export interface TabsProps<Value extends string> {
  tabs: readonly TabItem<Value>[];
  value?: Value;
  defaultValue?: Value;
  onValueChange?: (value: Value) => void;
  /** Called for a press on the tab that is chosen already. */
  onChosenPress?: (value: Value) => void;
  "aria-label"?: string;
  className?: string;
  /** Shown after the tabs. */
  end?: ReactNode;
  /** Draws the tabs as one control, like SegmentedControl. */
  segmented?: boolean;
  /** Makes the tabs a bar of one line: those that do not fit go into a menu at its end. */
  bar?: {
    className?: string;
    /**
      Whether the tabs give up their icons, and then get a line of their own below the buttons,
      before one of them goes into the menu.
    */
    ownLine?: boolean;
    /** Whether the empty part of the bar drags the window. */
    drags: boolean;
    /** What a tab shows takes the focus itself, also when it is chosen from the menu. */
    takesFocus?: boolean;
    /** Shown in front of the tabs. */
    start?: ReactNode;
    /** Shown right after the tabs. */
    beside?: ReactNode;
    /** Shown at the end of the bar. */
    end: ReactNode;
  };
}

/** Beside the label: the number, or a dot where the bar has no room for numbers. */
function Count({ number, tone, isShort }: { number: number; tone: CountTone; isShort: boolean }) {
  return (
    <span className="shrink-0 whitespace-pre">
      {isShort ? (
        <Mark tone={tone} className="ml-1.5 inline-block" />
      ) : (
        <span className={countColors[tone]}>{` ${number}`}</span>
      )}
    </span>
  );
}

export function Tabs<Value extends string>({
  tabs,
  value,
  defaultValue,
  onValueChange,
  onChosenPress,
  className,
  end,
  segmented = false,
  bar,
  ...aria
}: TabsProps<Value>) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue ?? tabs[0]?.value);
  const selected = value ?? uncontrolled;
  const fitting = useFittingTabs(
    tabs,
    tabs.findIndex((tab) => tab.value === selected),
    bar !== undefined,
    bar?.ownLine ?? false,
  );
  const choose = (next: Value) => {
    setUncontrolled(next);
    onValueChange?.(next);
  };
  const choseFromMenu = useRef(false);
  const rest = tabs.filter((_, index) => !fitting.shown[index]);
  const counted = rest.filter((tab) => tab.count);
  const waits = counted.find((tab) => tab.count?.tone === "asks") ?? counted[0];
  const list = (
    <BaseTabs.List
      {...aria}
      className={cx(
        "flex min-w-0 items-center gap-1",
        !bar && "max-w-full",
        segmented && "gap-0.5 rounded-full bg-control p-0.75",
      )}
    >
      {tabs.map((tab, index) =>
        fitting.shown[index] ? (
          <span
            key={tab.value}
            data-tab-slot={fitting.keys[index]}
            className={cx(
              "relative flex min-w-0 items-center gap-1",
              bar && tab.value !== selected && "shrink-0",
            )}
          >
            <BaseTabs.Tab
              aria-label={tab.name}
              title={tab.title}
              {...tab.drag}
              {...tab.menu}
              value={tab.value}
              disabled={tab.disabled}
              onClick={() => {
                if (tab.value === selected) onChosenPress?.(tab.value);
              }}
              className={cx(
                "inline-flex max-w-60 min-w-0 items-center gap-1.5 rounded-full",
                tab.close ? "ps-3 pe-8" : "px-3",
                segmented ? "h-7 data-active:bg-control-chosen" : "h-7.5 data-active:bg-chosen",
                "text-small font-medium whitespace-nowrap text-muted transition-colors select-none",
                "not-data-disabled:hover:text-primary",
                "data-active:text-primary",
                inlineIcon,
                disabledLook,
                fitting.look && fitting.look !== "icons" && "[&>svg]:hidden",
              )}
            >
              {tab.icon}
              <span className="flex min-w-0">
                <span data-tab-label="" className="min-w-0 truncate">
                  <span>{tab.label}</span>
                </span>
                {tab.count && <Count {...tab.count} isShort={fitting.isShort} />}
              </span>
            </BaseTabs.Tab>
            {tab.close && (
              <IconButton
                label={tab.close.label}
                icon={<X />}
                onClick={tab.close.onClose}
                className="tab-close absolute end-1.25 [--icon-button-icon:calc(var(--spacing)*3.5)] [--icon-button-size:calc(var(--spacing)*5.5)]"
              />
            )}
            {tab.after}
          </span>
        ) : null,
      )}
      {!segmented && end}
    </BaseTabs.List>
  );
  return (
    <BaseTabs.Root
      value={selected ?? null}
      onValueChange={(next) => {
        const chosen = tabs.find((tab) => tab.value === next);
        if (chosen) choose(chosen.value);
      }}
      className={cx("flex min-w-0 flex-col gap-3", className)}
    >
      {bar ? (
        <div
          ref={fitting.whole}
          data-drag-region={bar.drags ? "" : undefined}
          className={cx(
            "flex shrink-0 items-center gap-1",
            bar.className,
            fitting.look === "own line" &&
              "flex-wrap py-2 [&>[data-tab-bar]]:order-last [&>[data-tab-bar]]:basis-full",
          )}
        >
          {bar.start}
          <div ref={fitting.bar} data-tab-bar="" className="flex min-w-0 flex-1 items-center gap-1">
            {list}
            {rest.length > 0 && (
              <Menu
                trigger={
                  <IconButton
                    label={["More tabs", ...counted.map((tab) => tab.name)].join(", ")}
                    tooltip="More tabs"
                    icon={
                      <Marked tone={waits?.count?.tone}>
                        <ChevronsRight />
                      </Marked>
                    }
                  />
                }
                onOpenChange={(open) => {
                  if (open) choseFromMenu.current = false;
                }}
                finalFocus={() => !(bar.takesFocus && choseFromMenu.current)}
              >
                {rest.map((tab) => (
                  <MenuItem
                    key={tab.value}
                    icon={tab.icon}
                    title={tab.title}
                    disabled={tab.disabled}
                    {...(tab.count && {
                      "aria-label": tab.name,
                      end: <span className={countColors[tab.count.tone]}>{tab.count.number}</span>,
                    })}
                    onClick={() => {
                      choseFromMenu.current = true;
                      choose(tab.value);
                    }}
                  >
                    {tab.label}
                  </MenuItem>
                ))}
              </Menu>
            )}
            <span ref={fitting.menu} hidden className="w-(--icon-button-size)" />
            <div ref={fitting.after} className="flex shrink-0 empty:hidden">
              {bar.beside}
            </div>
          </div>
          {bar.end}
        </div>
      ) : segmented ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {list}
          {end}
        </div>
      ) : (
        list
      )}
      {tabs.map((tab) =>
        tab.panel === undefined ? null : (
          <BaseTabs.Panel
            key={tab.value}
            value={tab.value}
            keepMounted={tab.isKept ?? false}
            className="min-w-0 text-ui"
          >
            {tab.isKept !== undefined ? (
              <Activity mode={tab.value === selected ? "visible" : "hidden"}>{tab.panel}</Activity>
            ) : (
              tab.panel
            )}
          </BaseTabs.Panel>
        ),
      )}
    </BaseTabs.Root>
  );
}
