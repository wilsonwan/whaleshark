import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initLayout } from "./layout/layout";
import { initAppearance } from "./theme/appearance";
import "./style.css";

initAppearance();
initLayout();
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
