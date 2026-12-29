import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  addMicrophone,
  maxMicrophones,
  type Microphone,
  microphoneIds,
  type MicrophoneTest,
  type MicrophoneTestState,
  moveMicrophone,
  ongoingSound,
  removeMicrophone,
  renameMicrophones,
  type SavedMicrophone,
  startMicrophoneTest,
  useDictationSource,
  usedMicrophone,
  useMicrophones,
  useUnheard,
} from "../dictation";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { SoundBars } from "../ui/SoundBars";
import { useMoving } from "./moving";
import { SettingsRow } from "./SettingsGroup";

/** What the browser engine calls the system's own choice. */
const madeUpIds = ["default", "communications"];

/** The connected microphones, or undefined until they are read, and what reads them again. */
function useConnected(microphone: Microphone) {
  const [connected, setConnected] = useState<readonly SavedMicrophone[]>();
  const latest = useRef<symbol>(undefined);
  const refresh = useCallback(() => {
    const current = Symbol();
    latest.current = current;
    void microphone
      .inputs()
      .catch(() => [])
      .then((inputs) => {
        if (current === latest.current)
          setConnected(inputs.map(({ value, label }) => ({ id: value, name: label })));
      });
  }, [microphone]);
  useEffect(() => {
    refresh();
    const unwatch = microphone.watchInputs(refresh);
    return () => {
      latest.current = undefined;
      unwatch();
    };
  }, [microphone, refresh]);
  return { connected, refresh };
}

export function Microphones() {
  const { connected, refresh } = useConnected(useDictationSource().microphone);
  return (
    <>
      <MicrophoneOrder connected={connected} />
      <TestMicrophone onOpened={refresh} />
    </>
  );
}

function Mark({ children }: { children: string }) {
  return <span className="shrink-0 text-small text-muted">{children}</span>;
}

function MicrophoneOrder({ connected }: { connected: readonly SavedMicrophone[] | undefined }) {
  const order = useMicrophones();
  useEffect(() => {
    if (connected) renameMicrophones(connected);
  }, [connected, order]);
  const labels = new Map(connected?.map(({ id, name }) => [id, name]));
  const entries = order.map(({ id, name }) => ({
    id,
    name: labels.get(id) ?? (name || "Unknown microphone"),
  }));
  const { list, dragged, said, grip } = useMoving(entries, moveMicrophone);
  const add = useRef<HTMLButtonElement>(null);
  const removers = useRef(new Map<string, HTMLButtonElement>());
  const used = usedMicrophone(
    order.map(({ id }) => id),
    [...labels.keys()],
  );
  const offered = (connected ?? []).filter(
    ({ id }) => !madeUpIds.includes(id) && !order.some((entry) => entry.id === id),
  );
  const remove = (index: number) => {
    const neighbour = entries[index + 1] ?? entries[index - 1];
    const next = neighbour && removers.current.get(neighbour.id);
    (next ?? add.current)?.focus();
    removeMicrophone(entries[index]!.id);
  };
  return (
    <SettingsRow
      name="Microphones"
      description="The first one that is connected is used"
      control={() => (
        <Menu
          align="end"
          trigger={
            <Button ref={add} disabled={order.length >= maxMicrophones}>
              Add
            </Button>
          }
        >
          {offered.map((input) => (
            <MenuItem key={input.id} onClick={() => addMicrophone(input)}>
              {input.name}
            </MenuItem>
          ))}
          {!offered.length && <MenuItem disabled>No other microphones found</MenuItem>}
        </Menu>
      )}
      below={(nameId) => (
        <>
          <ul
            ref={list}
            aria-labelledby={nameId}
            className="flex flex-col rounded-card bg-fill py-1"
          >
            {entries.map((entry, index) => (
              <li
                key={entry.id}
                className={cx(
                  "flex h-8 items-center gap-2 rounded-row px-1.5",
                  dragged === entry.id && "bg-control",
                  dragged !== undefined && "cursor-grabbing select-none",
                )}
              >
                {grip(entry, index)}
                <span title={entry.name} className="min-w-0 flex-1 truncate">
                  {entry.name}
                </span>
                {entry.id === used && <Mark>In use</Mark>}
                {labels.size > 0 && !labels.has(entry.id) && <Mark>Not connected</Mark>}
                <IconButton
                  ref={(button: HTMLButtonElement | null) => {
                    if (button) removers.current.set(entry.id, button);
                    else removers.current.delete(entry.id);
                  }}
                  label={`Remove ${entry.name}`}
                  icon={<X />}
                  onClick={() => remove(index)}
                />
              </li>
            ))}
            <li className="flex h-8 items-center gap-2 px-1.5">
              <span className="min-w-0 flex-1 truncate pl-10">System default</span>
              {labels.size > 0 && used === undefined && <Mark>In use</Mark>}
            </li>
          </ul>
          <span aria-live="polite" className="sr-only">
            {said}
          </span>
        </>
      )}
    />
  );
}

function TestMicrophone({ onOpened }: { onOpened: () => void }) {
  const source = useDictationSource();
  const [state, setState] = useState<MicrophoneTestState>();
  const running = useRef<MicrophoneTest>(undefined);
  useEffect(() => () => running.current?.leave(), []);
  const phase = state?.phase ?? "idle";
  const isRecording = phase === "recording";
  const isOn = isRecording || phase === "playing";
  const unheard = useUnheard(ongoingSound, isRecording);
  return (
    <SettingsRow
      name="Test microphone"
      description={
        phase === "idle" && "Records up to 10 seconds and plays it back. Nothing is sent or kept."
      }
      note={
        <>
          {state?.phase === "recording" && (
            <span className="flex items-center gap-2 text-small text-muted">
              <SoundBars feed={ongoingSound} />
              <span className="tabular-nums">{state.secondsLeft} s left</span>
            </span>
          )}
          <span aria-live="polite" className="text-small text-muted">
            {isRecording && <span className="sr-only">Recording</span>}
            {isRecording && unheard}
            {phase === "playing" && "Playing"}
            {state?.phase === "idle" && <span className="sr-only">The test ended</span>}
          </span>
          {state?.phase === "failed" && (
            <span role="alert" className="text-small text-error wrap-anywhere">
              {state.reason}
            </span>
          )}
        </>
      }
      control={(id) => (
        <Button
          aria-describedby={id}
          onClick={() => {
            if (isOn) running.current?.stop();
            else running.current = startMicrophoneTest(source, microphoneIds(), setState, onOpened);
          }}
        >
          {isOn ? "Stop" : "Record"}
        </Button>
      )}
    />
  );
}
