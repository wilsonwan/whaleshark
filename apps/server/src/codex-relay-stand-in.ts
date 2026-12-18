import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = new McpServer({ name: "messages", version: "1" });
server.registerTool("show_message", {}, () => ({ content: [{ type: "text", text: "Relayed" }] }));
await server.connect(new StdioServerTransport());
