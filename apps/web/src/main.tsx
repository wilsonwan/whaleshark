// First, so that zod loads without generating code: see jitless.ts.
import "./jitless";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startupDesktop } from "./desktop/desktop";
import { chooseDictationSource } from "./dictation/choose";
import { createMockDictationSource, intervalTicker } from "./dictation/mock-source";
import { DictationProvider } from "./dictation/source";
import { chooseTerminalSource } from "./terminals/choose";
import { createMockTerminalSource } from "./terminals/mock-source";
import { chooseFilesSource } from "./files/choose";
import { createMockFilesSource, sampleFolder, sampleFilePaths } from "./files/mock-source";
import { chooseGitSource } from "./git/choose";
import { createMockGitSource } from "./git/mock-source";
import { sampleGitRepositories } from "./git/sample-repositories";
import { initLayout } from "./layout/layout";
import { chooseSource } from "./sessions/choose";
import { createMockSource } from "./sessions/mock";
import { sampleSet } from "./sessions/sample";
import { initAppearance } from "./theme/appearance";
import "./style.css";

initAppearance();
initLayout();
// The server in the desktop app, and sample data in a plain browser. The mock source delivers
// its first state as it is made, before the first render.
function sampleSources() {
  const sample = sampleSet(Date.now());
  const folder = sampleFolder();
  const source = createMockSource(sample, { filePaths: sampleFilePaths(folder) });
  const git = createMockGitSource({
    onPullRequest: (id, summary) => source.setPullRequest(id, summary),
    repositories: sampleGitRepositories(sample.sessions.map((session) => session.id)),
  });
  return { source, git, files: createMockFilesSource(folder) };
}
let samples: ReturnType<typeof sampleSources> | undefined;
const mock = () => (samples ??= sampleSources());
const source = chooseSource(startupDesktop, () => mock().source);
const terminals = chooseTerminalSource(startupDesktop, () =>
  createMockTerminalSource(source, [
    {
      id: "sample-agent",
      target: { session: "s01" },
      folder: source.getState()!.projects[0]!.path,
      name: "Terminal 1",
      startedBy: "agent",
      agentInputAt: null,
      createdAt: Date.now(),
      cols: 80,
      rows: 24,
      offset: 0,
      title: null,
      state: "running",
    },
  ]),
);
const files = chooseFilesSource(startupDesktop, () => mock().files);
const git = chooseGitSource(startupDesktop, () => mock().git);
const dictation = chooseDictationSource(startupDesktop, () =>
  createMockDictationSource({ ticker: intervalTicker(400) }),
);
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <DictationProvider source={dictation}>
      <App desktop={startupDesktop} source={source} git={git} files={files} terminals={terminals} />
    </DictationProvider>,
  );
}
