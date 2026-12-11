import { fileURLToPath } from "node:url";
import { checkGradleWrapper } from "./gradle-wrapper-check.ts";

const wrapper = (name: string) =>
  fileURLToPath(new URL(`../apps/android/gradle/wrapper/${name}`, import.meta.url));

try {
  console.log(
    await checkGradleWrapper({
      propertiesPath: wrapper("gradle-wrapper.properties"),
      jarPath: wrapper("gradle-wrapper.jar"),
    }),
  );
} catch (error) {
  console.error(`The Gradle wrapper check failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
