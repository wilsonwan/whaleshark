// First, so that zod loads without generating code: see jitless.ts.
import "./jitless";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startupDesktop } from "./desktop/desktop";
import { chooseDictationSource } from "./dictation/choose";
import { createMockDictationSource, intervalTicker } from "./dictation/mock-source";
import { DictationProvider } from "./dictation/source";
import { chooseGitSource } from "./git/choose";
import { createMockGitSource } from "./git/mock-source";
import { sampleGitRepositories } from "./git/sample-repositories";
import { GitProvider } from "./git/source";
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
const source = chooseSource(startupDesktop, () => createMockSource(sampleSet(Date.now())));
const git = chooseGitSource(startupDesktop, () =>
  createMockGitSource({
    repositories: sampleGitRepositories(
      sampleSet(Date.now()).sessions.map((session) => session.id),
    ),
  }),
);
const dictation = chooseDictationSource(startupDesktop, () =>
  createMockDictationSource({ ticker: intervalTicker(400) }),
);
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <DictationProvider source={dictation}>
      <GitProvider source={git}>
        <App desktop={startupDesktop} source={source} />
      </GitProvider>
    </DictationProvider>,
  );
}
