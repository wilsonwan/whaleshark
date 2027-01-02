import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vite-plus/test";
import { resetComments, resetSeenFiles } from "../changes";
import { resetDrafts } from "../composer/drafts";
import { resetUnsent } from "../composer";
import { forgetConversation } from "../conversation";
import { resetComposerFocus } from "../composer/focus";
import { forgetAllProjectsAnswers } from "../forge/AllList";
import { resetShowOnly } from "../sidebar-filter";
import { leaveAllComputers, resetSavedSettings } from "../saved-settings";
import { resetToolTabs } from "../shell/tool-tabs";
import { resetProjectPanes, setToolsWide } from "../layout";
import { restoreRealTimers } from "./timers";
import { waitTimeout } from "../../../../scripts/test-waits.ts";

configure({ asyncUtilTimeout: waitTimeout });

afterEach(() => {
  restoreRealTimers();
  cleanup();
  resetDrafts();
  resetUnsent();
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
  resetProjectPanes();
  for (const name of ["mode", "font", "scale"]) delete document.documentElement.dataset[name];
});
