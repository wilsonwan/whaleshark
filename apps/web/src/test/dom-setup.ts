import { cleanup } from "@testing-library/react";
import { afterEach } from "vite-plus/test";

afterEach(() => {
  cleanup();
  localStorage.clear();
  for (const name of ["mode", "font", "scale"]) delete document.documentElement.dataset[name];
});
