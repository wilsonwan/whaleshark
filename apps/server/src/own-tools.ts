/** How agents write the name of a tool of Whaleshark's own server. GitHub Copilot adds random digits. */
const ownName = /^(?:mcp__whaleshark__|whaleshark(?:\.|__|_|[0-9a-f]{20}-))(.+)$/su;

/** What an agent's name for a tool leaves without the server, when that server can be our own. */
export const ownToolName = (name: string): string | undefined => ownName.exec(name)?.[1];
