import { cleanup } from "@testing-library/react";
import { afterEach } from "vite-plus/test";
import { resetDrafts } from "../composer/drafts";
import { forgetConversation } from "../conversation/VoiceConversation";
import { resetComposerFocus } from "../composer/focus";
import { forgetAllProjectsAnswers } from "../forge/AllList";
import { resetSavedSettings } from "../saved-settings/store";
import { resetToolTabs } from "../shell/tool-tabs";
import { setToolsWide } from "../shell/tools-wide";

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetSavedSettings();
  resetDrafts();
  resetComposerFocus();
  resetToolTabs();
  forgetAllProjectsAnswers();
  forgetConversation();
  setToolsWide(false);
  for (const name of ["mode", "font", "scale"]) delete document.documentElement.dataset[name];
});
