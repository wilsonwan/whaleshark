/**
 * Every name taken from the OpenTelemetry GenAI conventions, which are not stable yet:
 * https://github.com/open-telemetry/semantic-conventions-genai, read on 2026-12-23. The token
 * counts of input include what was read from and written to a cache, as they define it.
 */
export const genAi = {
  operation: "gen_ai.operation.name",
  agent: "gen_ai.agent.name",
  conversation: "gen_ai.conversation.id",
  model: "gen_ai.request.model",
  tool: "gen_ai.tool.name",
  inputTokens: "gen_ai.usage.input_tokens",
  outputTokens: "gen_ai.usage.output_tokens",
  cacheReadTokens: "gen_ai.usage.cache_read.input_tokens",
  cacheWriteTokens: "gen_ai.usage.cache_write.input_tokens",
  reasoningTokens: "gen_ai.usage.reasoning.output_tokens",
  mcpMethod: "mcp.method.name",
} as const;

export const genAiOperations = { agent: "invoke_agent", tool: "execute_tool" } as const;

/** What an error is called when no name of the set fits it, by OpenTelemetry's `error.type`. */
export const otherError = "_OTHER";
