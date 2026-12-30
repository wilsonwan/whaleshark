import {
  type FolderMark,
  folderCustomIconsFeature,
  folderMarkColors,
  folderMarkSchema,
  letterIcon,
  missionIcons,
} from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { FolderIcon, offers, ProjectIcon } from "../projects";
import {
  type ConnectionStatus,
  type IconChoice,
  type JoinedProject,
  type Outcome,
  type Project,
  type ProjectChoices,
  useSource,
} from "../sessions";
import { Button } from "../ui/Button";
import { DialogFrame, DialogTitle } from "../ui/Dialog";
import { SegmentedControl } from "../ui/SegmentedControl";
import { iconPictures } from "../ui/icon-pictures";
import { Catalogue, MarkField, Pictures, Swatches } from "./IconChoices";
import { useChooseAll } from "./StartRows";

const sections = [
  { label: "Symbols", value: "symbol" },
  { label: "Emoji", value: "emoji" },
  { label: "Initials", value: "initials" },
  { label: "Pictures", value: "pictures" },
] as const;
type Section = (typeof sections)[number]["value"];

function suggestedInitials(name: string) {
  const words = name.match(/[\p{L}\p{Nd}]+/gu) ?? [];
  const letters =
    words.length > 1
      ? words
          .slice(0, 2)
          .map((word) => Array.from(word)[0])
          .join("")
      : (words[0] ?? "");
  return Array.from(letters.toUpperCase()).slice(0, 2).join("");
}

function markLabel(mark: FolderMark) {
  if (mark.kind === "emoji") return mark.value;
  const color = folderMarkColors[mark.color]?.name;
  const label =
    mark.kind === "symbol"
      ? missionIcons.find(({ icon }) => icon === mark.name)?.label
      : mark.value;
  return [label, color].join(" · ");
}

function usePictures(project: string, connection: ConnectionStatus | undefined) {
  const source = useSource();
  const on =
    connection?.source === "sample"
      ? "sample"
      : connection?.state.state === "connected"
        ? connection.state.connection
        : undefined;
  const [listed, setListed] = useState<Outcome<readonly IconChoice[]>>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let shown = true;
    setListed(undefined);
    if (on === undefined) return;
    void source.listProjectIcons(project).then((pictures) => {
      if (shown) setListed(pictures);
    });
    return () => {
      shown = false;
    };
  }, [source, project, on, attempt]);
  return { listed, retry: () => setAttempt((last) => last + 1) };
}

interface Preview {
  label: string;
  icon: FolderMark | string | null;
  choice?: Pick<ProjectChoices, "icon" | "folderMark">;
}

function picturePreview(
  saved: Project,
  path: string | undefined,
  icons: readonly IconChoice[],
): Preview {
  if (path === undefined) {
    return saved.folderMark
      ? { icon: saved.folderMark, label: markLabel(saved.folderMark) }
      : { icon: icons[0]?.url ?? null, label: "Automatic" };
  }
  if (path === letterIcon) return { icon: null, label: "The first letter", choice: { icon: path } };
  const picture = icons.find((icon) => icon.path === path);
  return { icon: picture?.url ?? null, label: path, ...(picture && { choice: { icon: path } }) };
}

function markPreview(draft: FolderMark): Preview {
  const mark = folderMarkSchema.safeParse(draft).data;
  if (!mark || (mark.kind === "symbol" && !Object.hasOwn(iconPictures, mark.name)))
    return { label: "Choose an icon", icon: null };
  return { label: markLabel(mark), icon: mark, choice: { icon: letterIcon, folderMark: mark } };
}

export function IconDialog({
  entry,
  project,
  onClose,
}: {
  entry: JoinedProject;
  project: Project;
  onClose: () => void;
}) {
  const { targets, chooseAll } = useChooseAll(entry);
  const supportsMarks =
    targets.length > 0 &&
    targets.every(({ source }) => offers(source.getConnection(), folderCustomIconsFeature));
  const [saved] = useState(project);
  const original = saved.folderMark;
  const [section, setSection] = useState<Section>(original?.kind ?? "pictures");
  const active = supportsMarks ? section : "pictures";
  const [name, setName] = useState(original?.kind === "symbol" ? original.name : "folder");
  const [color, setColor] = useState(original && original.kind !== "emoji" ? original.color : 0);
  const [emoji, setEmoji] = useState(original?.kind === "emoji" ? original.value : "");
  const [initials, setInitials] = useState(() =>
    original?.kind === "initials" ? original.value : suggestedInitials(entry.name),
  );
  const [path, setPath] = useState(original ? undefined : saved.icon);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { listed, retry } = usePictures(project.id, targets[0]?.source.getConnection());
  const icons = listed?.ok ? listed.value : [];
  const selected = path ?? (original ? undefined : (icons[0]?.path ?? letterIcon));
  const marks = {
    symbol: { kind: "symbol", name, color },
    emoji: { kind: "emoji", value: emoji },
    initials: { kind: "initials", value: initials, color },
  } as const;
  const { choice, label, icon } =
    active === "pictures" ? picturePreview(saved, path, icons) : markPreview(marks[active]);
  const showSavedPicture =
    active === "pictures" &&
    icon === null &&
    path !== letterIcon &&
    path === saved.icon &&
    path === project.icon &&
    !project.folderMark;
  const problem = targets.length ? failure : "Reconnect to save this icon.";

  const cancel = () => {
    if (!pending.current) onClose();
  };
  const save = async () => {
    if (pending.current || !choice) return;
    pending.current = true;
    setSaving(true);
    setFailure(null);
    const outcome = await chooseAll(choice);
    pending.current = false;
    if (outcome.ok) onClose();
    else {
      setSaving(false);
      setFailure(outcome.failure.message);
    }
  };

  return (
    <DialogFrame
      open
      onOpenChange={(open) => !open && cancel()}
      className="top-1/2 left-1/2 h-148 max-h-[calc(100dvh-32px)] w-116 max-w-[calc(100vw-32px)] -translate-1/2 gap-4 px-5 py-5 text-ui"
    >
      <DialogTitle className="text-title">Change icon</DialogTitle>
      <div className="flex shrink-0 items-center gap-3" aria-live="polite" data-icon-preview="">
        {showSavedPicture ? (
          <ProjectIcon own project={project.id} name={entry.name} size="size-10" />
        ) : (
          <FolderIcon name={entry.name} size="size-10" icon={icon} />
        )}
        <div className="min-w-0">
          <bdi className="block truncate font-medium">{entry.name}</bdi>
          <bdi className="block truncate text-small text-muted" title={label}>
            {label}
          </bdi>
        </div>
      </div>
      {supportsMarks && (
        <SegmentedControl
          aria-label="Icon type"
          className="shrink-0 self-center"
          options={sections}
          value={active}
          onValueChange={(next) => {
            setSection(next);
            setFailure(null);
          }}
          disabled={saving}
        />
      )}
      <fieldset
        disabled={saving}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto"
      >
        {(active === "symbol" || active === "initials") && (
          <Swatches color={color} choose={setColor} />
        )}
        {(active === "emoji" || active === "initials") && (
          <MarkField
            emoji={active === "emoji"}
            value={active === "emoji" ? emoji : initials}
            change={active === "emoji" ? setEmoji : setInitials}
            valid={!!choice}
          />
        )}
        {(active === "symbol" || active === "emoji") && (
          <Catalogue
            key={active}
            emoji={active === "emoji"}
            color={color}
            value={active === "emoji" ? emoji : name}
            choose={active === "emoji" ? setEmoji : setName}
          />
        )}
        {active === "pictures" && (
          <Pictures
            folder={entry.name}
            selected={selected}
            listed={listed}
            retry={retry}
            choose={setPath}
          />
        )}
      </fieldset>
      {problem && (
        <p
          role="alert"
          className="max-h-20 shrink-0 overflow-y-auto text-small whitespace-pre-line text-error wrap-anywhere"
        >
          {problem}
        </p>
      )}
      <div className="flex shrink-0 justify-end gap-2">
        <Button onClick={cancel} disabled={saving}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={() => void save()}
          disabled={saving || !choice || !targets.length}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </DialogFrame>
  );
}
