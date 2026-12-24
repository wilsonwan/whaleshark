import { checkWay, formatWay, packWay, testWay } from "./guest-way-build.ts";
import { checkLicences, writeLicences } from "./guest-way-licences.ts";
import { wayNews } from "./guest-way-news.ts";
import { ensureGo, hostPlatform, wayPlatforms } from "./guest-way-toolchain.ts";
import { buildVersion, repositoryVersion } from "./release-version.ts";

export const wayUsage = `Usage: pnpm way <command>
  format              formats the Go files
  check               checks the format, the modules, the code and the licences, and runs the tests
  test [-test.run=x]  runs the tests alone
  build               builds the program for each processor into apps/guest-way/dist
  licences            writes the list of the licences of its modules
  news                fails when Go or a module has a repair that the program lacks`;

export async function runWay([command, ...args]: readonly string[]): Promise<number> {
  try {
    if (args.length > 0 && command !== "test") {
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
        for (const file of packWay(await ensureGo(), version, wayPlatforms))
          console.log(`Built ${file}`);
        return 0;
      }
      case "licences":
        writeLicences(await ensureGo());
        return 0;
      case "news": {
        const news = await wayNews();
        for (const line of news) console.error(line);
        if (news.length === 0) console.log("Go and every module are up to date.");
        return news.length === 0 ? 0 : 1;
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
