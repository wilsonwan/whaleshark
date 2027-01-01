import { useState } from "react";
import { titleModelSchema, type ShortTextWriter } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { states } from "../agents/setup";
import { plainText } from "../git/paths";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import { canRun } from "../new-session/choose";
import { ComposerPicker, sessionAgentLabel } from "../new-session/ComposerPicker";
import { useModelList } from "../new-session/models";
import {
  hasFeature,
  SourceProvider,
  useSource,
  useTitleApiState,
  type ApiStatus,
} from "../sessions";
import { titleWriter } from "./machine-settings";
import { useTargets, type SettingsTarget } from "./scope";
import { useSetting, useTargetSetting } from "./setting";
import { SettingRow } from "./SettingRows";
import { TitleConnection, ModelInput } from "./TitleConnection";

interface LineProps {
  target: SettingsTarget;
  mixed: boolean;
  many: boolean;
}

function OtherWriterLine(props: LineProps) {
  useListAgentsWhenShown(useSource(), "settings");
  const { status } = useTitleApiState(
    props.target.settings?.titleWriter === "api" ? props.target : undefined,
  );
  return <WriterLine {...props} status={status} />;
}

function WriterLine({ target, mixed, many, status }: LineProps & { status: ApiStatus }) {
  const { list } = useAgentList(target.source);
  const choice = target.settings?.titleWriter;
  if (choice === "api") {
    const api = target.settings?.titleApi;
    const issue = !api
      ? "Set up the model by API key."
      : status?.ok === false
        ? "Could not check the key."
        : status && !status.value.canWriteTitles
          ? "Anthropic needs a key."
          : null;
    return (
      <span className="block wrap-anywhere" role={issue ? "status" : undefined}>
        {many &&
          `${target.name}: Model by API key${api ? ` · ${plainText(api.model)} · ${api.address}` : ""}${issue ? " — " : ""}`}
        {!many && api && `Session text goes to ${api.address}. `}
        {issue}
      </span>
    );
  }
  const writer = choice;
  const agent =
    list.status === "listed" ? list.agents.find((item) => item.id === writer?.agent) : undefined;
  const unavailable = writer && list.status === "listed" && !agent?.canWriteTitles;
  const cannotRun = agent?.canWriteTitles && !canRun(agent);
  if (!mixed && !unavailable && !cannotRun) return null;
  const reason = cannotRun && (agent.message?.trim() || states[agent.state].toLowerCase());
  const name = agent ? plainText(agent.name) : (writer?.agent ?? sessionAgentLabel);
  const summary = [name, writer?.model, writer?.thinkingLevel].filter(Boolean).join(" · ");
  return (
    <span role={unavailable || reason ? "status" : undefined} className="block wrap-anywhere">
      {(mixed || unavailable) && `${many ? `${target.name}: ` : ""}${summary}`}
      {unavailable && " — cannot write titles."}
      {reason && (
        <>
          {mixed ? " — cannot run" : `${name} cannot run on ${target.name}`}: {plainText(reason)}
          {!/[.!?…]$/u.test(reason) && "."}
        </>
      )}
    </span>
  );
}

export function TitleWriterSetting() {
  const source = useSource();
  const state = useSetting(titleWriter);
  useListAgentsWhenShown(source, "settings");
  const { list, reload } = useAgentList(source);
  const writer = state.value === "api" ? undefined : state.value;
  const many = state.targets.length > 1;
  const here = state.targets.find((target) => target.source === source);
  const { status, refresh } = useTitleApiState(here);
  const api = here?.settings?.titleApi;
  const stored =
    list.status === "listed" ? list.agents.find((item) => item.id === writer?.agent) : undefined;
  const agent = stored?.canWriteTitles ? stored : undefined;
  const models = useModelList(source, agent?.id ?? "", !!agent?.capabilities.models);
  function label() {
    if (state.mixed) return "Mixed";
    if (state.value === "api")
      return api ? `Model by API key · ${plainText(api.model)}` : "Model by API key";
    if (!writer) return sessionAgentLabel;
    return agent ? undefined : (stored?.name ?? writer.agent);
  }
  return (
    <>
      <SettingRow
        name="Written by"
        state={state}
        description={
          <>
            {many && (state.mixed || state.value === "api")
              ? "Session text goes to the agent’s provider or the address shown."
              : writer && "Session text goes to this agent’s provider."}
            {many &&
              here &&
              state.known &&
              (state.mixed ? ` Choices are from ${here.name}.` : ` Shown for ${here.name}.`)}
            {state.targets.map((target) =>
              target.source === source ? (
                <WriterLine
                  status={status}
                  key={target.machine}
                  target={target}
                  mixed={state.mixed}
                  many={many}
                />
              ) : (
                <SourceProvider key={target.machine} source={target.source}>
                  <OtherWriterLine target={target} mixed={state.mixed} many={many} />
                </SourceProvider>
              ),
            )}
          </>
        }
        control={() =>
          state.known && (
            <ComposerPicker
              key={source.routeKey}
              list={list}
              agent={agent}
              models={models.list}
              model={writer?.model ?? null}
              level={writer?.thinkingLevel ?? null}
              mode={null}
              arrow
              filled
              label={label()}
              automatic={state.mixed}
              disabled={state.disabled}
              onUseSessionAgent={() => void state.write(null)}
              onUseApi={() => void state.write("api")}
              apiSelected={state.value === "api"}
              onPick={({ agent, model, level }) =>
                void state.write({ agent, model, thinkingLevel: level })
              }
              retryAgents={reload}
              retryModels={models.reload}
            />
          )
        }
      />
      <ShortWriterRows field="gitTextWriter" />
      <ShortWriterRows field="dictationWriter" />
      {here && (
        <TitleConnection
          key={here.machine}
          target={here}
          many={many}
          status={status}
          refresh={refresh}
        />
      )}
    </>
  );
}

type Field = "gitTextWriter" | "dictationWriter";

export function writerSummary(target: SettingsTarget | undefined, field: Field) {
  const settings = target?.settings;
  const own = settings?.[field];
  const choice = own ?? settings?.titleWriter;
  const name =
    choice === "api" || (choice && "api" in choice)
      ? [choice === "api" ? settings?.titleApi?.model : choice.model, settings?.titleApi?.address]
          .filter(Boolean)
          .join(" · ") || "Model by API key"
      : choice
        ? [choice.agent, choice.model ?? "Default model", choice.thinkingLevel]
            .filter(Boolean)
            .join(" · ")
        : sessionAgentLabel;
  return (own ? "" : "Follows Written by · ") + plainText(name);
}

export function ShortWriterRows({ field, target }: { field: Field; target?: SettingsTarget }) {
  const scope = useTargets(false);
  const targets = target ? [target] : scope;
  return targets.map(
    (t) =>
      hasFeature(t.connection, "short-text-writers") && (
        <SourceProvider key={t.machine} source={t.source}>
          <ShortWriterRow target={t} field={field} many={targets.length > 1} />
        </SourceProvider>
      ),
  );
}

function ShortWriterRow({
  target,
  field,
  many,
}: {
  target: SettingsTarget;
  field: Field;
  many: boolean;
}) {
  const source = target.source;
  const state = useTargetSetting<ShortTextWriter | null>(
    {
      id: field,
      read: (s) => s[field] ?? null,
      change: (value) =>
        field === "gitTextWriter" ? { gitTextWriter: value } : { dictationWriter: value },
    },
    [target],
    false,
  );
  useListAgentsWhenShown(source, "settings");
  const { list, reload } = useAgentList(source);
  const value = state.value;
  const choice = value && "agent" in value ? value : undefined;
  const agent =
    list.status === "listed"
      ? list.agents.find((a) => a.id === choice?.agent && a.canWriteTitles)
      : undefined;
  const models = useModelList(source, agent?.id ?? "", !!agent?.capabilities.models);
  const api = target.settings?.titleApi;
  const [pick, setPick] = useState(false);
  const name = field === "gitTextWriter" ? "Git writing model" : "Clean-up model";
  return (
    <SettingRow
      name={many ? name + " on " + target.name : name}
      state={state}
      description={writerSummary(target, field)}
      control={() => (
        <ComposerPicker
          list={list}
          agent={agent}
          models={models.list}
          model={choice?.model ?? null}
          level={choice?.thinkingLevel ?? null}
          mode={null}
          arrow
          filled
          label={
            !value
              ? "Follow Written by"
              : "api" in value
                ? plainText(value.model)
                : agent
                  ? undefined
                  : value.agent
          }
          writerLabel={many ? name + " on " + target.name : name}
          inheritLabel="Follow Written by"
          automatic={!value}
          disabled={state.disabled}
          onUseSessionAgent={() => {
            setPick(false);
            void state.write(null);
          }}
          onUseApi={() => setPick(true)}
          apiSelected={!!value && "api" in value}
          onPick={({ agent, model, level }) => {
            setPick(false);
            void state.write({ agent, model, thinkingLevel: level });
          }}
          retryAgents={reload}
          retryModels={models.reload}
        />
      )}
      below={() => (
        <>
          {value && (
            <Button
              disabled={state.disabled}
              onClick={() => {
                setPick(false);
                void state.write(null);
              }}
            >
              Follow Written by
            </Button>
          )}
          {pick &&
            (api ? (
              <ApiChoice
                key={api.address + api.kind}
                initial={value && "api" in value ? value.model : api.model}
                target={target}
                save={(model) => {
                  void state.write({ api: true, model });
                  setPick(false);
                }}
                close={() => setPick(false)}
              />
            ) : (
              <p>Set up Model by API key in Sessions first.</p>
            ))}
        </>
      )}
    />
  );
}

function ApiChoice({
  target,
  initial,
  save,
  close,
}: {
  target: SettingsTarget;
  initial: string;
  save: (model: string) => void;
  close: () => void;
}) {
  const [model, setModel] = useState(initial);
  const [models, setModels] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  async function check(test: boolean) {
    setBusy(true);
    setNote("");
    try {
      const reply = await target.source.checkTitleApi(test ? { model } : {});
      if (!reply.ok) setNote(plainText(reply.failure.message));
      else if (test)
        setNote(
          reply.value.respondingModel
            ? plainText(reply.value.respondingModel) + " responded."
            : "Could not confirm generation.",
        );
      else setModels(reply.value.models);
    } finally {
      setBusy(false);
    }
  }
  const disabled = busy || !titleModelSchema.safeParse(model).success;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <ModelInput
        model={model}
        setModel={(m) => {
          setNote("");
          setModel(m);
        }}
        models={models}
        locked={busy}
      />
      <Button disabled={busy} onClick={() => void check(false)}>
        List models
      </Button>
      <Button disabled={disabled} onClick={() => void check(true)}>
        Test
      </Button>
      <Button disabled={disabled} onClick={() => save(model)}>
        Save
      </Button>
      <Button onClick={close}>Cancel</Button>
      <span role="status">{note}</span>
    </div>
  );
}
