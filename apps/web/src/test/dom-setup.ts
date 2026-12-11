import { cleanup } from "@testing-library/react";
import { afterEach } from "vite-plus/test";
import { resetDrafts } from "../composer/drafts";
import { resetComposerFocus } from "../composer/focus";

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetDrafts();
  resetComposerFocus();
  for (const name of ["mode", "font", "scale"]) delete document.documentElement.dataset[name];
});
