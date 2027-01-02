import { checkWay, formatWay, packWay, testWay } from "./guest-way-build.ts";
import { checkLicences, writeLicences } from "./guest-way-licences.ts";
import { wayNews, type Ask } from "./guest-way-news.ts";
import { ensureGo, hostPlatform, wayPlatforms, type WayPlatform } from "./guest-way-toolchain.ts";
import { readGoModules } from "./licences/go-modules.ts";
import { buildVersion, repositoryVersion } from "./release-version.ts";

/** What `news` ends with when there is some. A failure of any other kind ends with 1 or 2. */
export const newsCode = 3;

export const wayUsage = `Usage: pnpm way <command>
  format              formats the Go files
  check               checks the format, the modules, the code and the licences, and runs the tests
  test [-test.run=x]  runs the tests alone
  build [platform]    builds the program for ${wayPlatforms.join(" or ")} into apps/guest-way/dist, or
                      for each when none is named
  licences            writes the list of the licences of its modules
  news                asks whether Go or a module has a repair that the program lacks. It ends with
                      0 when there is none, ${newsCode} when there is one, and 1 when it could not ask`;

/** The platforms that `build` is asked for, or undefined when it is asked for something else. */
export function platformsToBuild(args: readonly string[]): readonly WayPlatform[] | undefined {
  if (args.length === 0) return wayPlatforms;
  const named = wayPlatforms.filter((platform) => platform === args[0]);
  return args.length === 1 && named.length === 1 ? named : undefined;
}

export async function runWay([command, ...args]: readonly string[], ask?: Ask): Promise<number> {
  try {
    const platforms = platformsToBuild(args);
    if (args.length > 0 && command !== "test" && !(command === "build" && platforms)) {
      console.error(wayUsage);
      return 2;
    }
    switch (command) {
      case "format":
        formatWay(await ensureGo());
        return 0;
      case "check": {
        const platform = hostPlatform();
        const go = await ensureGo();
        checkLicences(go);
        checkWay(go, platform);
        return 0;
      }
      case "test": {
        const platform = hostPlatform();
        testWay(await ensureGo(), platform, args);
        return 0;
      }
      case "build": {
        const version = buildVersion(repositoryVersion(), process.env);
        for (const file of packWay(await ensureGo(), version, platforms ?? []))
          console.log(`Built ${file}`);
        return 0;
      }
      case "licences":
        writeLicences(await ensureGo());
        return 0;
      case "news": {
        const news = await wayNews(readGoModules(), ask);
        console.log(news.join("\n") || "Go and every module are up to date.");
        return news.length === 0 ? 0 : newsCode;
      }
      default:
        console.error(wayUsage);
        return 2;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
