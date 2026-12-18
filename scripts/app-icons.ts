import { join } from "node:path";
import { writeAppIcons } from "./app-icons-make.ts";

writeAppIcons(join(import.meta.dirname, ".."));
