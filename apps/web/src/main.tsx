import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initAppearance } from "./theme/appearance";
import "./style.css";

initAppearance();
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
