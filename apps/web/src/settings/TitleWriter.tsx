import { states } from "../agents/setup";
import { plainText } from "../git/paths";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import { canRun } from "../new-session/choose";
import { ComposerPicker, sessionAgentLabel } from "../new-session/ComposerPicker";
import { useModelList } from "../new-session/models";
import { SourceProvider, useSource } from "../sessions/data";
import { titleWriter } from "./machine-settings";
import type { SettingsTarget } from "./scope";
import { useSetting } from "./setting";
import { SettingRow } from "./SettingRows";
import { TitleConnection, useTitleApiState, type ApiStatus } from "./TitleConnection";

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
      ? "Set up a model API connection."
      : status?.ok === false
        ? "Could not check the key."
        : status && !status.value.canWriteTitles
          ? "Anthropic needs a key."
          : null;
    return (
      <span className="block wrap-anywhere" role={issue ? "status" : undefined}>
        {many &&
          `${target.name}: Model API${api ? ` · ${plainText(api.model)} · ${api.address}` : ""}${issue ? " — " : ""}`}
        {!many &&
          api &&
          `Session text for titles, branch names, pull request text and dictation clean-up is sent to ${api.address}. `}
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
    if (state.value === "api") return api ? `Model API · ${plainText(api.model)}` : "Model API";
    if (!writer) return sessionAgentLabel;
    return agent ? undefined : (stored?.name ?? writer.agent);
  }
  return (
    <>
      <SettingRow
        name="Title writer"
        state={state}
        description={
          <>
            {many && (state.mixed || state.value === "api")
              ? "Session text for titles, branch names, pull request text and dictation clean-up goes to the agent’s provider or the API address shown."
              : state.value !== "api" &&
                "For agent writers, session text for titles, branch names, pull request text and dictation clean-up is sent to the agent's provider."}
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
              fast={false}
              mode={null}
              arrow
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
      {here && (
        <TitleConnection key={here.machine} target={here} status={status} refresh={refresh} />
      )}
    </>
  );
}
