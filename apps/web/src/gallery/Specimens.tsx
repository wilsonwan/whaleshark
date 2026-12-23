import {
  Archive,
  Check,
  Copy,
  FolderPlus,
  GitBranch,
  Monitor,
  Moon,
  PanelLeft,
  Pencil,
  Plus,
  Settings,
  SquareTerminal,
  Sun,
  Trash2,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Dialog, DialogClose } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { SuggestField, SuggestList } from "../ui/SuggestField";
import { DetailSection, ItemColumns } from "../ui/ItemColumns";
import { KeyHint } from "../ui/KeyHint";
import { ListDetail, moveAmongRows, useListBeside } from "../ui/ListDetail";
import { Menu, MenuCheckboxItem, MenuGroup, MenuItem, MenuSeparator } from "../ui/Menu";
import { NeedsYouCard } from "../ui/NeedsYouCard";
import { Popover } from "../ui/Popover";
import { RadioGroup } from "../ui/RadioGroup";
import { Row } from "../ui/Row";
import { ScrollArea } from "../ui/ScrollArea";
import { Select as SearchSelect } from "../ui/SearchSelect";
import { SectionHeading } from "../ui/SectionHeading";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Stepper } from "../ui/Stepper";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { Tabs } from "../ui/Tabs";
import { Tooltip } from "../ui/Tooltip";
import { cx } from "../ui/classes";

const longLabel = "Approve and run this command on build-linux for the rest of the session";

/** The names of the base components, in the order the gallery shows them. */
export const componentNames = [
  "Button",
  "Icon button",
  "Input",
  "Field with suggestions",
  "Select",
  "Search select",
  "Checkbox",
  "Radio group",
  "Switch",
  "Segmented control",
  "Stepper",
  "Tabs",
  "Tooltip",
  "Menu",
  "Popover",
  "Dialog",
  "Badge",
  "Key hint",
  "Scroll area",
  "Row",
  "Section heading",
  "Card that needs the owner",
  "List with details",
  "Item with a column of details",
] as const;

type ComponentName = (typeof componentNames)[number];

function Specimen({ name, children }: { name: ComponentName; children: ReactNode }) {
  const id = `component-${name.toLowerCase().replaceAll(" ", "-")}`;
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-4 rounded-sheet border border-line bg-sheet p-4"
    >
      <h3 id={id} className="text-ui font-semibold">
        {name}
      </h3>
      <div className="flex flex-wrap gap-x-8 gap-y-5">{children}</div>
    </section>
  );
}

function Example({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex max-w-full min-w-0 flex-col gap-2">
      <span className="text-meta text-subtle">{label}</span>
      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function SampleStepper({ name, start = 15 }: { name: string; start?: number }) {
  const [size, setSize] = useState(start);
  return (
    <Stepper
      name={name}
      text={`${size} px`}
      smaller={size > 12 ? size - 1 : undefined}
      larger={size < 22 ? size + 1 : undefined}
      onValueChange={setSize}
      onReset={size === 15 ? undefined : () => setSize(15)}
    />
  );
}

function Narrow({ children }: { children: ReactNode }) {
  return <div className="flex w-48 max-w-full min-w-0">{children}</div>;
}

const fontItems = [
  { value: "geist", label: "Geist" },
  { value: "inter", label: "Inter and JetBrains Mono" },
  { value: "system", label: "System" },
] as const;

const permissionItems = [
  { value: "ask", label: "Ask for everything" },
  { value: "edits", label: "Accept edits" },
  { value: "full", label: "Full access" },
  { value: "long", label: longLabel },
] as const;

const deviceOptions = [
  { value: "auto", label: "Auto" },
  { value: "gpu", label: "GPU" },
  { value: "cpu", label: "CPU" },
] as const;

const sessions = [
  "Implement SSH tunnel reconnect",
  "Fix rate-limit retry headers",
  "Add virtualized diff scroll",
  "Index repo search tokens",
  "Audit WebSocket reconnects",
  "Benchmark Postgres pooler",
  "Release checklist v0.0.1",
  "Update OpenAPI spec",
  "Tune CI cache keys",
  "Draft agent capability table",
  "Trace keepalive timeouts",
  "Review cleanup plan",
  "Port worktree sweep",
  "Profile terminal worker",
  "Split protocol package",
  "Write migration backup",
];

export function Specimens() {
  return (
    <div className="flex flex-col gap-4">
      <Specimen name="Button">
        <Example label="Default">
          <Button>Commit</Button>
          <Button variant="primary">Update PR</Button>
          <Button variant="danger">Delete</Button>
        </Example>
        <Example label="Small">
          <Button size="small">Commit</Button>
          <Button size="small" variant="primary" icon={<Check />}>
            Update PR
          </Button>
          <Button size="small" variant="danger">
            Delete
          </Button>
        </Example>
        <Example label="With icon">
          <Button icon={<Plus />}>New session</Button>
          <Button variant="primary" icon={<Check />}>
            Approve once
          </Button>
        </Example>
        <Example label="Disabled">
          <Button disabled>Commit</Button>
          <Button variant="primary" disabled>
            Update PR
          </Button>
          <Button variant="danger" disabled>
            Delete
          </Button>
        </Example>
        <Example label="Long label">
          <Narrow>
            <Button>{longLabel}</Button>
          </Narrow>
        </Example>
      </Specimen>

      <Specimen name="Icon button">
        <Example label="Plain">
          <IconButton label="Settings" icon={<Settings />} />
          <IconButton label="New folder" icon={<FolderPlus />} />
        </Example>
        <Example label="Filled">
          <IconButton variant="filled" label="Edit" icon={<Pencil />} />
          <IconButton variant="filled" label="Copy" icon={<Copy />} />
        </Example>
        <Example label="Pressed and not pressed">
          <IconButton label="Sidebar" icon={<PanelLeft />} defaultPressed />
          <IconButton label="Terminal" icon={<SquareTerminal />} defaultPressed={false} />
        </Example>
        <Example label="Disabled">
          <IconButton label="Archive" icon={<Archive />} disabled />
          <IconButton variant="filled" label="Delete" icon={<Trash2 />} disabled />
          <IconButton label="Sidebar" icon={<PanelLeft />} defaultPressed disabled />
        </Example>
        <Example label="Long label">
          <IconButton label={longLabel} icon={<Check />} />
        </Example>
      </Specimen>

      <Specimen name="Input">
        <Example label="Default">
          <div className="w-56">
            <Input aria-label="Search" placeholder="Search…" />
          </div>
        </Example>
        <Example label="With value">
          <div className="w-56">
            <Input aria-label="Session title" defaultValue="Implement SSH tunnel reconnect" />
          </div>
        </Example>
        <Example label="Monospaced">
          <div className="w-56">
            <Input mono aria-label="Worktree folder" defaultValue="~/.whaleshark/worktrees/" />
          </div>
        </Example>
        <Example label="Disabled">
          <div className="w-56">
            <Input aria-label="Disabled input" placeholder="Search…" disabled />
          </div>
        </Example>
        <Example label="Long value">
          <Narrow>
            <Input aria-label="Long value" defaultValue={longLabel} />
          </Narrow>
        </Example>
      </Specimen>

      <Specimen name="Field with suggestions">
        <Example label="One value, known or not">
          <SuggestFieldSample />
        </Example>
        <Example label="Several values: Enter adds one">
          <SuggestListSample />
        </Example>
      </Specimen>

      <Specimen name="Select">
        <Example label="Selected">
          <div className="w-52">
            <Select aria-label="Font" items={fontItems} defaultValue="geist" />
          </div>
        </Example>
        <Example label="Placeholder">
          <div className="w-52">
            <Select
              aria-label="Permission mode"
              items={permissionItems}
              placeholder="Choose a mode"
            />
          </div>
        </Example>
        <Example label="Disabled">
          <div className="w-52">
            <Select aria-label="Disabled select" items={fontItems} defaultValue="inter" disabled />
          </div>
        </Example>
        <Example label="Long label">
          <Narrow>
            <Select aria-label="Long select" items={permissionItems} defaultValue="long" />
          </Narrow>
        </Example>
      </Specimen>

      <Specimen name="Search select">
        <Example label="Selected">
          <div className="w-52">
            <SearchSelect aria-label="Search fonts" items={fontItems} defaultValue="geist" />
          </div>
        </Example>
        <Example label="Placeholder">
          <div className="w-52">
            <SearchSelect
              aria-label="Search modes"
              items={permissionItems}
              placeholder="Choose a mode"
            />
          </div>
        </Example>
        <Example label="Disabled">
          <div className="w-52">
            <SearchSelect
              aria-label="Disabled search select"
              items={fontItems}
              defaultValue="inter"
              disabled
            />
          </div>
        </Example>
      </Specimen>

      <Specimen name="Checkbox">
        <Example label="Unchecked and checked">
          <Checkbox label="Stage all" />
          <Checkbox label="Run hooks" defaultChecked />
        </Example>
        <Example label="Disabled">
          <Checkbox label="Unchecked" disabled />
          <Checkbox label="Checked" defaultChecked disabled />
        </Example>
        <Example label="Long label">
          <Narrow>
            <Checkbox label={longLabel} />
          </Narrow>
        </Example>
      </Specimen>

      <Specimen name="Radio group">
        <Example label="Default">
          <RadioGroup
            aria-label="Shortcut mode"
            defaultValue="auto"
            options={[
              { value: "auto", label: "Auto" },
              { value: "toggle", label: "Toggle" },
              { value: "hold", label: "Hold" },
            ]}
          />
        </Example>
        <Example label="Disabled option">
          <RadioGroup
            aria-label="Model"
            defaultValue="nano"
            options={[
              { value: "nano", label: "Cohere Transcribe 2 Nano" },
              { value: "full", label: "Cohere Transcribe 2", disabled: true },
            ]}
          />
        </Example>
        <Example label="Disabled group">
          <RadioGroup
            aria-label="Disabled group"
            defaultValue="a"
            disabled
            options={[
              { value: "a", label: "Checked" },
              { value: "b", label: "Unchecked" },
            ]}
          />
        </Example>
        <Example label="Long label">
          <Narrow>
            <RadioGroup aria-label="Long labels" options={[{ value: "long", label: longLabel }]} />
          </Narrow>
        </Example>
      </Specimen>

      <Specimen name="Switch">
        <Example label="Off and on">
          <Switch label="Clean-up by model" />
          <Switch label="Automatic sweep" defaultChecked />
        </Example>
        <Example label="Mixed">
          <Switch label="Several values" mixed />
        </Example>
        <Example label="Disabled">
          <Switch label="Off" disabled />
          <Switch label="On" defaultChecked disabled />
        </Example>
        <Example label="Long label">
          <Narrow>
            <Switch label={longLabel} />
          </Narrow>
        </Example>
      </Specimen>

      <Specimen name="Segmented control">
        <Example label="Default">
          <SegmentedControl
            aria-label="Compute device"
            options={deviceOptions}
            defaultValue="auto"
          />
        </Example>
        <Example label="With icons">
          <SegmentedControl
            aria-label="Colour mode sample"
            defaultValue="light"
            options={[
              { value: "system", label: "System", icon: <Monitor /> },
              { value: "light", label: "Light", icon: <Sun /> },
              { value: "dark", label: "Dark", icon: <Moon /> },
            ]}
          />
        </Example>
        <Example label="Disabled">
          <SegmentedControl
            aria-label="Disabled control"
            options={deviceOptions}
            defaultValue="gpu"
            disabled
          />
          <SegmentedControl
            aria-label="Disabled segment"
            defaultValue="auto"
            options={[
              { value: "auto", label: "Auto" },
              { value: "gpu", label: "GPU", disabled: true },
              { value: "cpu", label: "CPU" },
            ]}
          />
        </Example>
        <Example label="Long label">
          <SegmentedControl
            aria-label="Long segments"
            defaultValue="long"
            options={[
              { value: "long", label: longLabel },
              { value: "short", label: "Short" },
            ]}
          />
        </Example>
      </Specimen>

      <Specimen name="Stepper">
        <Example label="Default">
          <SampleStepper name="Sample size" />
        </Example>
        <Example label="Changed, at its end">
          <SampleStepper name="Changed size" start={22} />
        </Example>
      </Specimen>

      <Specimen name="Tabs">
        <Example label="Default">
          <Tabs
            aria-label="Panes"
            tabs={[
              { value: "changes", label: "Changes", panel: <PanelText>4 files changed</PanelText> },
              { value: "terminal", label: "Terminal", panel: <PanelText>pnpm test</PanelText> },
              { value: "browser", label: "Browser", panel: <PanelText>No page open</PanelText> },
            ]}
          />
        </Example>
        <Example label="With icons and a disabled tab">
          <Tabs
            aria-label="Views"
            tabs={[
              { value: "branch", label: "Branch", icon: <GitBranch /> },
              { value: "terminal", label: "Terminal", icon: <SquareTerminal /> },
              { value: "settings", label: "Settings", icon: <Settings />, disabled: true },
            ]}
          />
        </Example>
        <Example label="Long label">
          <Tabs
            aria-label="Long tabs"
            tabs={[
              { value: "long", label: longLabel },
              { value: "short", label: "Short" },
            ]}
          />
        </Example>
      </Specimen>

      <Specimen name="Tooltip">
        <Example label="On a button">
          <Tooltip content="Commit the staged changes">
            <Button>Hover or focus me</Button>
          </Tooltip>
        </Example>
        <Example label="On an icon button">
          <IconButton variant="filled" label="Open settings" icon={<Settings />} />
        </Example>
        <Example label="Long label">
          <Tooltip content={longLabel}>
            <Button>Long tooltip</Button>
          </Tooltip>
        </Example>
      </Specimen>

      <Specimen name="Menu">
        <Example label="With icons, key hints, checked items and groups">
          <Menu trigger={<Button>Session</Button>}>
            <MenuItem icon={<Pencil />} hint="F2">
              Rename
            </MenuItem>
            <MenuItem icon={<Copy />} hint="Ctrl+Shift+C">
              Copy branch name
            </MenuItem>
            <MenuItem icon={<Archive />} disabled>
              Archive
            </MenuItem>
            <MenuSeparator />
            <MenuGroup label="Show">
              <MenuCheckboxItem defaultChecked>Subagents</MenuCheckboxItem>
              <MenuCheckboxItem hint="Ctrl+`">Terminal</MenuCheckboxItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem icon={<Trash2 />}>{longLabel}</MenuItem>
          </Menu>
        </Example>
        <Example label="Wide, with a line of detail below each name">
          <Menu wide trigger={<Button>New automation</Button>}>
            <MenuItem icon={<Plus />}>Blank automation</MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Sun />} detail="What changed overnight · Every weekday at 08:30">
              Morning briefing
            </MenuItem>
            <MenuItem icon={<Moon />} detail={longLabel}>
              Nightly tests
            </MenuItem>
          </Menu>
        </Example>
        <Example label="Disabled trigger">
          <Menu trigger={<Button disabled>Session</Button>}>
            <MenuItem>Rename</MenuItem>
          </Menu>
        </Example>
      </Specimen>

      <Specimen name="Popover">
        <Example label="Default">
          <PopoverSample />
        </Example>
      </Specimen>

      <Specimen name="Dialog">
        <Example label="Default">
          <Dialog
            trigger={<Button>Open dialog</Button>}
            title="General"
            description="Defaults for new sessions on this connection."
            footer={
              <>
                <DialogClose>
                  <Button>Cancel</Button>
                </DialogClose>
                <DialogClose>
                  <Button variant="primary">Save</Button>
                </DialogClose>
              </>
            }
          >
            <div className="flex flex-col gap-3">
              <Switch label="Automatic sweep of merged worktrees" />
              <div className="flex items-center justify-between gap-3">
                <span className="text-ui">Default permission mode</span>
                <div className="w-44">
                  <Select
                    aria-label="Default permission mode"
                    items={permissionItems}
                    defaultValue="full"
                  />
                </div>
              </div>
            </div>
          </Dialog>
        </Example>
        <Example label="Long title">
          <Dialog trigger={<Button>Open long dialog</Button>} title={longLabel}>
            <p className="text-prose">The title is cut with an ellipsis.</p>
          </Dialog>
        </Example>
        <Example label="Disabled trigger">
          <Dialog trigger={<Button disabled>Open dialog</Button>} title="Unavailable" />
        </Example>
      </Specimen>

      <Specimen name="Badge">
        <Example label="Variants">
          <Badge>build-linux</Badge>
          <Badge variant="accent">Working</Badge>
          <Badge variant="approval">Appr</Badge>
        </Example>
        <Example label="Long label">
          <Narrow>
            <Badge>{longLabel}</Badge>
          </Narrow>
        </Example>
      </Specimen>

      <Specimen name="Key hint">
        <Example label="Shortcuts">
          <KeyHint>Ctrl+K</KeyHint>
          <KeyHint>Alt+Up</KeyHint>
          <KeyHint>Mod+Shift+D</KeyHint>
        </Example>
      </Specimen>

      <Specimen name="Scroll area">
        <Example label="Vertical">
          <ScrollArea aria-label="Sessions" className="h-48 w-72 rounded-card bg-fill">
            <ul className="flex flex-col p-1">
              {sessions.map((session) => (
                <li
                  key={session}
                  className="truncate rounded-mark px-2 py-1.5 text-ui hover:bg-hover"
                >
                  {session}
                </li>
              ))}
            </ul>
          </ScrollArea>
        </Example>
      </Specimen>

      <Specimen name="Row">
        <Example label="Pressable, chosen and disabled">
          <div className="w-80 max-w-full">
            <Row icon={<GitBranch />} title="Load pictures as you scroll" onClick={noop} />
            <Row
              icon={<GitBranch />}
              title="Speed up the order list"
              detail="#90 · shop-api"
              end="5h"
              chosen
              onClick={noop}
            />
            <Row icon={<GitBranch />} title="Rename the basket" disabled onClick={noop} />
          </div>
        </Example>
        <Example label="With a control">
          <div className="w-80 max-w-full">
            <Row
              title="Fast mode"
              detail="Quicker answers"
              end={<Switch aria-label="Fast mode" />}
            />
            <Row
              title={longLabel}
              detail={longLabel}
              end={<IconButton label="Archive the row" icon={<Archive />} />}
              onClick={noop}
            />
          </div>
        </Example>
        <Example label="On the window's background">
          <div className="w-80 max-w-full rounded-card bg-window p-2">
            <Row title="Fix the flaky sign-in test" detail="Wants to run git push" onClick={noop} />
            <Row title="Add order export" detail="Making exports stream" chosen onClick={noop} />
          </div>
        </Example>
      </Specimen>

      <Specimen name="Section heading">
        <Example label="Plain, and with something at the end">
          <div className="w-80 max-w-full">
            <SectionHeading level={4}>Needs you</SectionHeading>
            <SectionHeading level={4} end="6">
              Yours
            </SectionHeading>
            <SectionHeading level={4}>{longLabel}</SectionHeading>
          </div>
        </Example>
      </Specimen>

      <Specimen name="Card that needs the owner">
        <Example label="Open">
          <CommandCard title="Run this command?" />
        </Example>
        <Example label="Folded">
          <CommandCard title="Run this other command?" defaultOpen={false} />
        </Example>
        <Example label="Long title">
          <CommandCard title={longLabel} />
        </Example>
      </Specimen>

      <Specimen name="List with details">
        <Example label="Room for both: drag the line between them, and close with Escape">
          <ListDetailSample className="w-240" />
        </Example>
        <Example label="No room for both: the details take the place of the list">
          <ListDetailSample className="w-100" />
        </Example>
      </Specimen>

      <Specimen name="Item with a column of details">
        <Example label="Room for the column">
          <ItemColumnsSample className="w-240" />
        </Example>
        <Example label="No room: the details lie below">
          <ItemColumnsSample className="w-100" />
        </Example>
      </Specimen>
    </div>
  );
}

function PanelText({ children }: { children: ReactNode }) {
  return <p className="rounded-row bg-fill px-3 py-2 font-code text-code text-muted">{children}</p>;
}

function noop() {}

function PopoverSample() {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      trigger={<Button>Open popover</Button>}
      label="Clean-up"
      open={open}
      onOpenChange={setOpen}
    >
      <Switch label="Automatic sweep" />
      <p className="text-small text-muted">Merged worktrees are removed after a week.</p>
    </Popover>
  );
}

function ItemColumnsSample({ className }: { className: string }) {
  return (
    <div className={cx("@container max-w-full", className)}>
      <ItemColumns
        main={<p>Look for new versions of our packages, and run the tests with them.</p>}
        aside={
          <>
            <DetailSection title="Project" edit={{ label: "Edit project", run: noop }}>
              <span className="text-small">shop-api</span>
            </DetailSection>
            <DetailSection title="Labels" empty />
          </>
        }
      />
    </div>
  );
}

const sampleWidths = { default: 300, min: 220 };

const sampleLabels = ["bug", "checkout", "speed"];
function SuggestFieldSample() {
  const [value, setValue] = useState("");
  return (
    <div className="w-56">
      <SuggestField
        aria-label="Sample label"
        placeholder="Any"
        suggestions={sampleLabels}
        value={value}
        onValueChange={setValue}
      />
    </div>
  );
}
function SuggestListSample() {
  const [values, setValues] = useState(["bug"]);
  return (
    <div className="w-72">
      <SuggestList
        aria-label="Sample labels"
        placeholder="Any"
        suggestions={sampleLabels}
        values={values}
        onValuesChange={setValues}
        max={3}
      />
    </div>
  );
}

function ListDetailSample({ className }: { className: string }) {
  const [width, setWidth] = useState(sampleWidths.default);
  const [chosen, choose] = useState<string>();
  const used = useRef(false);
  const go = (next?: string) => {
    used.current = true;
    choose(next);
  };
  return (
    <div className="max-w-full overflow-x-auto">
      <div className={cx("flex h-72 rounded-card border border-line", className)}>
        <ListDetail
          name="sample list"
          width={width}
          widths={sampleWidths}
          onWidthChange={setWidth}
          place={chosen}
          takesFocus={() => used.current}
          onClose={() => go()}
          empty="Choose a session to see it here"
          list={
            <ul
              data-focus=""
              tabIndex={-1}
              aria-label="Sample sessions"
              className="overflow-y-auto p-2 outline-none"
              onKeyDown={moveAmongRows}
            >
              {sessions.map((title, index) => (
                <li key={title}>
                  <button
                    type="button"
                    data-row={title}
                    aria-current={title === chosen || undefined}
                    data-current={title === chosen ? "" : undefined}
                    tabIndex={title === (chosen ?? sessions[0]) ? 0 : -1}
                    className={cx(
                      "w-full truncate rounded-row px-2.5 py-2 text-left",
                      title === chosen ? "bg-chosen" : "hover:bg-hover",
                    )}
                    onClick={() => go(title)}
                  >
                    {index + 1}. {title}
                  </button>
                </li>
              ))}
            </ul>
          }
          detail={chosen && <DetailSample title={chosen} onBack={() => go()} />}
        />
      </div>
    </div>
  );
}

function DetailSample({ title, onBack }: { title: string; onBack: () => void }) {
  const besideList = useListBeside();
  return (
    <div className="flex flex-col items-start gap-3 p-4">
      {!besideList && <Button onClick={onBack}>Back to the list</Button>}
      <h4 data-focus="" tabIndex={-1} className="text-title font-semibold outline-none">
        {title}
      </h4>
      <p className="text-muted">What you choose opens here, and the list stays where it was.</p>
    </div>
  );
}

function CommandCard({ title, defaultOpen }: { title: string; defaultOpen?: boolean }) {
  return (
    <NeedsYouCard
      className="w-110 max-w-full"
      icon={<SquareTerminal />}
      title={title}
      defaultOpen={defaultOpen}
      actions={
        <>
          <Button>Deny</Button>
          <Button variant="primary">Allow once</Button>
        </>
      }
    >
      <pre className="rounded-row bg-control px-3 py-2 font-code text-code whitespace-pre-wrap">
        git push -u origin fix-sign-in-test
      </pre>
      <p className="text-small text-muted">Push the branch so the PR can be opened</p>
    </NeedsYouCard>
  );
}
