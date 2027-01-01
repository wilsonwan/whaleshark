import {
  envNameSchema,
  maxSecretReasonLength,
  mcpCommandSchema,
  mcpArgumentSchema,
  type McpDefinition,
  mcpNameSchema,
} from "@whaleshark/protocol";
import { z } from "zod";
import { previewJson } from "../given-secrets.ts";
import { MethodError } from "../method-error.ts";
import { characters, defineTool } from "./catalogue.ts";
import { ActionRefused, maxPermissionPreview, personPermission } from "./person-permission.ts";

export const mcpAddServer = defineTool({
  name: "mcp_add_server",
  title: "Add a local MCP server",
  area: "settings",
  description:
    "Use this when the person asks to add a local MCP server. Choose project for this folder or all for every folder on this computer. Supply only a public command and public arguments. If the program needs a key, give only its environment variable name in secretEnv. Let Whaleshark collect and save the key privately. Never ask for its value. Returns the saved id, name and scope. The tools are available in new sessions.",
  core: false,
  needsTurn: true,
  askFirst: true,
  asksPerson: true,
  input: z.strictObject({
    name: mcpNameSchema.meta({ maxLength: 32 }),
    scope: z.enum(["project", "all"]).meta({ maxLength: 7 }),
    command: mcpCommandSchema.meta({ minLength: 1, maxLength: 1024 }),
    args: z.array(mcpArgumentSchema.meta({ minLength: 1, maxLength: 4096 })).max(64),
    secretEnv: envNameSchema.meta({ maxLength: 128 }).optional(),
  }),
  invalidInput:
    "Give a valid MCP name, explicit project or all scope, command, public arguments and at most one environment variable name.",
  async run(call) {
    const { conversation, session, input } = call;
    const list = conversation?.mcpList?.();
    if (!conversation || !list) return { error: "MCP settings are unavailable." };
    const { name, command, args, scope, secretEnv } = input;
    const definition: McpDefinition = {
      name,
      enabled: scope === "all",
      transport: {
        kind: "command",
        command,
        args,
        env: {},
        secretEnv: secretEnv ? [secretEnv] : [],
      },
    };
    const project = conversation.session(session).data.project;
    const folder = scope === "project" ? project : undefined;
    const access =
      folder === undefined ? "all folders on this computer" : "the current folder on this computer";
    const shown = { name, command, args, secretEnv, scope };
    if (characters(previewJson(shown)) > maxPermissionPreview)
      return { error: "The program and arguments are too long to show for approval." };
    const destination = previewJson([command, ...args]);
    const reason = secretEnv
      ? `Whaleshark saves ${secretEnv} privately on this computer for ${name} without giving it to the agent. The program and arguments are ${destination}. The program receives the key in ${access}.`
      : null;
    if (reason && characters(reason) > maxSecretReasonLength)
      return { error: "The program and arguments are too long to show with the key request." };
    const permission = personPermission(call, {
      tool: "mcp_add_server",
      title: `Add MCP server ${name}?`,
      reason: `Allow access for ${access}.`,
      shown,
    });
    if (!permission) return { error: "A running turn is required." };
    const check = () => {
      permission.check();
      if (
        !conversation.mcpTrusted(session, project) ||
        args.some((arg) => permission.scrub(arg) !== arg)
      )
        throw new ActionRefused();
    };
    const save = (values?: Record<string, string>, commit?: (write: () => void) => void) => {
      check();
      const { id } = list.addFromSession(definition, folder, values, commit);
      return { text: JSON.stringify({ id, name, scope }) };
    };
    try {
      check();
      list.checkAddition(definition, folder);
      await permission.approve();
      if (!secretEnv) return save();
      check();
      list.checkAddition(definition, folder);
      return await conversation.askForMcpKey(
        session,
        {
          kind: "secret",
          label: `Key for ${name}`,
          reason,
          mcp: { name, scope, variable: secretEnv },
        },
        permission.signal,
        (value, commit) => save({ [secretEnv]: value }, commit),
      );
    } catch (error) {
      if (error instanceof ActionRefused)
        return { error: "Adding this MCP server was declined or is not permitted." };
      if (
        error instanceof MethodError &&
        (error.code === "conflict" || error.code === "limit_reached")
      )
        return { error: error.message };
      return {
        error: "Could not add the MCP server. Check the program, folder access and storage.",
      };
    }
  },
});
