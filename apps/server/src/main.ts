import { argv } from "node:process";

const [command, ...args] = argv.slice(2);

if (command === "attach") {
  const { runAttach } = await import("./attach.ts");
  await runAttach(args);
} else if (command === "pair") {
  const { runPairCommand } = await import("./phones/pair-command.ts");
  await runPairCommand(args);
} else if (command === "hub-take") {
  const { runHubTakeCommand } = await import("./hub/take-command.ts");
  await runHubTakeCommand(args);
} else if (command === "link-take") {
  const { runLinkTakeCommand } = await import("./hub/take-command.ts");
  await runLinkTakeCommand(args);
} else if (command === "hold") {
  const { runHold } = await import("./hold.ts");
  await runHold(args);
} else if (command === "record") {
  const { runRecordCommand } = await import("./record/ask/command.ts");
  await runRecordCommand(args);
} else if (command === "guest-proof") {
  const { runGuestProof } = await import("./guests/proof-command.ts");
  await runGuestProof();
} else if (command === "update") {
  const { runUpdateCommand } = await import("./self-update/command.ts");
  await runUpdateCommand(args);
} else {
  const [
    { checkCacheMs },
    { environmentReader },
    { agents },
    { runCli },
    { systemHostName },
    { modelList },
    { createHandlers },
    { SessionMovePacking },
    { migrations },
    { maxProjects },
    { idleCloseMs, maxSessions },
    { gatherMs },
    { firstTools },
    { systemSleepBlock },
    { accountPhones },
    { gitHubToolFor },
  ] = await Promise.all([
    import("./agent-checks.ts"),
    import("./agent-environment.ts"),
    import("./agents.ts"),
    import("./cli.ts"),
    import("./machine.ts"),
    import("./dictation/models.ts"),
    import("./methods.ts"),
    import("./session-move-packing.ts"),
    import("./migrations.ts"),
    import("./projects.ts"),
    import("./sessions.ts"),
    import("./missions/together.ts"),
    import("./tools/first-tools.ts"),
    import("./awake/sleep-block.ts"),
    import("./phones/account.ts"),
    import("./forge-github-tool-release.ts"),
  ]);
  await runCli(argv.slice(2), {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        gatherMs,
        checkCacheMs,
        adapters: agents,
        movePacking: (options) => new SessionMovePacking(options),
        environment: environmentReader(),
        gitHubTool: { release: gitHubToolFor(process.platform, process.arch) },
        dictation: { list: modelList, program: () => ({ backend: "real" }) },
        serviceManager: true,
        tools: firstTools(),
        sleepBlock: systemSleepBlock,
        phones: accountPhones(parts),
      }),
    hostName: systemHostName,
  });
}
