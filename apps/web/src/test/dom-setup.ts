import { cleanup } from "@testing-library/react";
import { afterEach } from "vite-plus/test";
import { resetComments, resetSeenFiles } from "../changes";
import { resetDrafts } from "../composer/drafts";
import { forgetConversation } from "../conversation";
import { resetComposerFocus } from "../composer/focus";
import { forgetAllProjectsAnswers } from "../forge/AllList";
import { resetShowOnly } from "../sidebar-filter";
import { leaveAllComputers, resetSavedSettings } from "../saved-settings";
import { resetToolTabs } from "../shell/tool-tabs";
import { setToolsWide } from "../shell/tools-wide";

afterEach(() => {
  cleanup();
  resetDrafts();
  resetComments();
  resetSeenFiles();
  leaveAllComputers();
  localStorage.clear();
  sessionStorage.clear();
  resetSavedSettings();
  resetShowOnly();
  resetComposerFocus();
  resetToolTabs();
  forgetAllProjectsAnswers();
  forgetConversation();
  setToolsWide(false);
  for (const name of ["mode", "font", "scale"]) delete document.documentElement.dataset[name];
});
