import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initLayout } from "./layout/layout";
import { createMockSource } from "./sessions/mock";
import { sampleSet } from "./sessions/sample";
import { initAppearance } from "./theme/appearance";
import "./style.css";

initAppearance();
initLayout();
// The only source in this slice, in the plain browser and in the desktop app. It delivers
// its first state as it is made, before the first render.
const source = createMockSource(sampleSet(Date.now()));
const root = document.getElementById("root");
if (root) createRoot(root).render(<App source={source} />);
