// A failure the agent can act on. The message is sent to the agent as the
// result of the tool call, so it must not contain internal details.
export class McpToolError extends Error {}
