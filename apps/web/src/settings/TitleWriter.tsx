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

interface LineProps {
  target: SettingsTarget;
  mixed: boolean;
  many: boolean;
}

function OtherWriterLine(props: LineProps) {
  useListAgentsWhenShown(useSource(), "settings");
  return <WriterLine {...props} />;
}

function WriterLine({ target, mixed, many }: LineProps) {
  const { list } = useAgentList(target.source);
  const choice = target.settings?.titleWriter;
  const writer = choice === "api" ? undefined : choice;
  const agent =
    list.status === "listed" ? list.agents.find((item) => item.id === writer?.agent) : undefined;
  const unavailable = writer && list.status === "listed" && !agent?.canWriteTitles;
  const cannotRun = agent?.canWriteTitles && !canRun(agent);
  if (!mixed && !unavailable && !cannotRun) return null;
  const reason = cannotRun && (agent.message?.trim() || states[agent.state].toLowerCase());
  const name = agent ? plainText(agent.name) : (writer?.agent ?? sessionAgentLabel);
  return (
    <>
      {(mixed || unavailable) && (
        <span role={unavailable ? "status" : undefined} className="block wrap-anywhere">
          {many && `${target.name}: `}
          {[name, writer?.model, writer?.thinkingLevel].filter(Boolean).join(" · ")}
          {unavailable && " — cannot write titles."}
        </span>
      )}
      {reason && (
        <span role="status" className="block wrap-anywhere">
          {`${name} cannot run on ${target.name}: ${plainText(reason)}`}
          {!/[.!?…]$/u.test(reason) && "."}
        </span>
      )}
    </>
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
  const stored =
    list.status === "listed" ? list.agents.find((item) => item.id === writer?.agent) : undefined;
  const agent = stored?.canWriteTitles ? stored : undefined;
  const models = useModelList(source, agent?.id ?? "", !!agent?.capabilities.models);
  return (
    <SettingRow
      name="Title writer"
      state={state}
      description={
        <>
          Writes session titles, branch names, pull request text and dictation clean-up. The text is
          sent to this agent's provider.
          {many &&
            here &&
            state.known &&
            (state.mixed ? ` Choices are from ${here.name}.` : ` Shown for ${here.name}.`)}
          {state.targets.map((target) =>
            target.source === source ? (
              <WriterLine key={target.machine} target={target} mixed={state.mixed} many={many} />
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
            label={
              state.mixed
                ? "Mixed"
                : !writer
                  ? sessionAgentLabel
                  : !agent
                    ? (stored?.name ?? writer.agent)
                    : undefined
            }
            automatic={state.mixed}
            disabled={state.disabled}
            onUseSessionAgent={() => void state.write(null)}
            onPick={({ agent, model, level }) =>
              void state.write({ agent, model, thinkingLevel: level })
            }
            retryAgents={reload}
            retryModels={models.reload}
          />
        )
      }
    />
  );
}
