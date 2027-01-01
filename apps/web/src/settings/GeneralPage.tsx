import { SummaryChoices } from "../session-summary";
import { ChangeSettings } from "./ChangeSettings";
import { ColourThemes } from "./ColourThemes";
import { savedSettings } from "@whaleshark/protocol";
import { useBackground, useSetBackground } from "../desktop";
import { useDesktop } from "../connection";
import { useSavedSetting } from "../saved-settings";
import { codeFontLabels, codeFonts, fontPresetLabels, fontPresets, modeLabels } from "../theme";
import { Select } from "../ui/SearchSelect";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { confirmations, type Confirmation } from "./confirmations";
import { PanelMovement } from "./PanelMovement";
import { SameEverywhereSetting } from "./SameEverywhereSetting";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { PixelSetting, ZoomSetting } from "./SizeSettings";
import { SidebarEntriesSetting } from "./SidebarEntriesSetting";

const modeOptions = (["light", "dark", "system"] as const).map((mode) => ({
  value: mode,
  label: modeLabels[mode],
}));
const readerOptions = savedSettings["reader.mode"].values.map((mode) => ({
  value: mode,
  label: mode,
}));
const readerDescriptions = {
  Minimal: "Show final answers and failures, with steps you can open",
  Balanced: "Group related steps to keep replies easy to scan",
  Full: "Show progress updates and tool calls in detail",
};
const quitKeyItems = [
  { value: "hold", label: "Hold" },
  { value: "twice", label: "Press twice" },
  { value: "once", label: "At once" },
] as const;
const quitKeyDescriptions = {
  hold: "Two quick presses quit too",
  twice: "Holding does not quit",
  once: "One press quits",
};
const fontItems = fontPresets.map((font) => ({ value: font, label: fontPresetLabels[font] }));
const codeFontItems = codeFonts.map((font) => ({ value: font, label: codeFontLabels[font] }));

export function GeneralPage() {
  const [theme, setTheme] = useSavedSetting("theme");
  const [font, setFont] = useSavedSetting("font");
  const [codeFont, setCodeFont] = useSavedSetting("codeFont");
  return (
    <SettingsPageBody>
      <SettingsGroup title="Look">
        <SettingsRow
          name="Colours"
          description="System follows this computer"
          control={(id) => (
            <SegmentedControl
              aria-labelledby={id}
              options={modeOptions}
              value={theme}
              onValueChange={setTheme}
            />
          )}
        />
        <ColourThemes />
        <SettingsRow
          name="Font"
          description="For the interface, and for code unless you choose another"
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-auto"
              items={fontItems}
              value={font}
              onValueChange={setFont}
            />
          )}
        />
        <SettingsRow
          name="Code font"
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-auto"
              items={codeFontItems}
              value={codeFont}
              onValueChange={setCodeFont}
            />
          )}
        />
        <ZoomSetting description="Only on this computer" />
        <PixelSetting setting="messageTextSize" name="Message size" />
        <PixelSetting setting="codeTextSize" name="Code size" />
        <PanelMovement />
        <SettingsRow
          name="Session summary"
          description="Right-click the card to choose details, or drag its handles to arrange them."
          control={(id) => <SummaryChoices labelledBy={id} />}
        />
      </SettingsGroup>
      <ChangeSettings />
      <ConversationSettings />
      <SettingsGroup title="Sidebar">
        <SidebarEntriesSetting />
      </SettingsGroup>
      <SettingsGroup title="Your devices">
        <SameEverywhereSetting />
        <LinuxBackgroundSetting />
      </SettingsGroup>
      <SettingsGroup title="Ask first">
        {(Object.keys(confirmations) as Confirmation[]).map((confirmation) => (
          <ConfirmationSetting key={confirmation} confirmation={confirmation} />
        ))}
        <QuitKeySetting />
      </SettingsGroup>
    </SettingsPageBody>
  );
}

function LinuxBackgroundSetting() {
  const { platform, background } = useDesktop();
  const state = useBackground(background);
  const { busy, failure, set } = useSetBackground(background);
  if (platform !== "linux") return null;
  const available = !!background && state.trayAvailable === true;
  return (
    <SettingsRow
      name="Keep running in the background"
      description={
        available
          ? "Closing hides the window and notifications continue. Use the system tray icon to reopen or quit Whaleshark."
          : "This desktop has no usable system tray. Closing the window quits Whaleshark."
      }
      failure={failure}
      control={(id) => (
        <Switch
          aria-labelledby={id}
          checked={available && state.on}
          disabled={!available || busy}
          onCheckedChange={(on) => void set(on)}
        />
      )}
    />
  );
}

function ConversationSettings() {
  const [mode, setMode] = useSavedSetting("reader.mode");
  const [reports, setReports] = useSavedSetting("reader.foldReports");
  const [expand, setExpand] = useSavedSetting("reader.expandReasoning");
  const [fileLinks, setFileLinks] = useSavedSetting("reader.fileLinks");
  const [gitLinks, setGitLinks] = useSavedSetting("reader.gitLinks");
  return (
    <SettingsGroup title="Conversations" caption="Only in this app">
      <SettingsRow
        name="What to show"
        description={readerDescriptions[mode]}
        control={(id) => (
          <SegmentedControl
            aria-labelledby={id}
            options={readerOptions}
            value={mode}
            onValueChange={setMode}
          />
        )}
      />
      <SettingsRow
        name="Fold earlier reports"
        description="In Balanced and Minimal, open earlier short updates from subagents and watched pull requests whenever you need them."
        control={(id) => (
          <Switch aria-labelledby={id} checked={reports} onCheckedChange={setReports} />
        )}
      />
      <SettingsRow
        name="Expand reasoning"
        description={
          mode === "Minimal"
            ? "Choose Show steps to see reasoning in Minimal"
            : "Open reasoning summaries by default"
        }
        control={(id) => (
          <Switch
            aria-labelledby={id}
            disabled={mode === "Minimal"}
            checked={expand}
            onCheckedChange={setExpand}
          />
        )}
      />
      <SettingsRow
        name="Open file links in"
        description="Choose where to read files named in answers"
        control={(id) => (
          <SegmentedControl
            aria-labelledby={id}
            options={[
              { label: "Dialog", value: "dialog" },
              { label: "Side pane", value: "pane" },
            ]}
            value={fileLinks}
            onValueChange={setFileLinks}
          />
        )}
      />
      <SettingsRow
        name="Open commit and pull request links in"
        description="For links to this conversation’s GitHub repository"
        control={(id) => (
          <SegmentedControl
            aria-labelledby={id}
            options={[
              { label: "Whaleshark", value: "app" },
              { label: "Browser", value: "browser" },
            ]}
            value={gitLinks}
            onValueChange={setGitLinks}
          />
        )}
      />
    </SettingsGroup>
  );
}

function ConfirmationSetting({ confirmation }: { confirmation: Confirmation }) {
  const [asks, setAsks] = useSavedSetting(`ask.${confirmation}`);
  const { name, description } = confirmations[confirmation];
  return (
    <SettingsRow
      name={name}
      description={description}
      control={(id) => <Switch aria-labelledby={id} checked={asks} onCheckedChange={setAsks} />}
    />
  );
}

function QuitKeySetting() {
  const { quitKey } = useDesktop();
  const [choice, setChoice] = useSavedSetting("window.quitKey");
  if (!quitKey) return null;
  return (
    <SettingsRow
      name="Quit with Ctrl+Q"
      description={quitKeyDescriptions[choice]}
      control={(id) => (
        <Select
          aria-labelledby={id}
          className="w-auto"
          items={quitKeyItems}
          value={choice}
          onValueChange={setChoice}
        />
      )}
    />
  );
}
