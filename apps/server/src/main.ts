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
  const [{ runCli }, { production }] = await Promise.all([
    import("./cli.ts"),
    import("./production.ts"),
  ]);
  await runCli(argv.slice(2), production);
}
