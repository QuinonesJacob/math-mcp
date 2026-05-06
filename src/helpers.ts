/**
 * MCP tool-result helpers. Same shape as resume-studio's _helpers so the
 * two MCP servers feel consistent when called from the same Claude session.
 */

/** Wrap a JSON-serializable value as an MCP text-content tool result. */
export function jsonOk(value: unknown): {
  content: Array<{ type: "text"; text: string }>;
} {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

/** Wrap a tool handler so thrown errors become structured MCP tool errors. */
export function withToolErrors<TArgs, TResult>(
  fn: (args: TArgs) => Promise<TResult>,
): (args: TArgs) => Promise<
  TResult | { content: Array<{ type: "text"; text: string }>; isError: true }
> {
  return async (args) => {
    try {
      return await fn(args);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: `error: ${message}` }],
        isError: true,
      };
    }
  };
}
