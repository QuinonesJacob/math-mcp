/**
 * The kitchen-sink expression evaluator. Use this when no domain-specific
 * tool fits — e.g. "(2+3) * sqrt(16)", "a^2 + b^2 with a=3 b=4", or
 * arbitrary one-offs. Domain ops (finance, stats, units) have their own
 * tools; prefer those when they apply.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { math } from "../engine.js";
import { jsonOk, withToolErrors } from "../helpers.js";

export function registerCalculateTool(server: McpServer): void {
  server.tool(
    "calculate",
    "Evaluate any mathjs expression and return the result. Supports arithmetic, algebra, trigonometry, matrices, and unit-aware math (e.g. '5 cm to inch'). Use this only when no domain-specific tool (finance_*, stats_*, convert_units) covers the operation — those return structured outputs that are easier to compose. Pass `variables` to bind names used in the expression: calculate('a^2 + b^2', { a: 3, b: 4 }) → 25.",
    {
      expression: z
        .string()
        .min(1)
        .describe("A mathjs expression. Examples: 'sqrt(3^2 + 4^2)', '2 * pi * r', 'mean([1,2,3,4])', '5 inch to cm'."),
      variables: z
        .record(z.string(), z.number())
        .optional()
        .describe("Variable bindings referenced by the expression."),
    },
    withToolErrors(async ({ expression, variables }) => {
      const scope = variables ?? {};
      const raw = math.evaluate(expression, scope);
      return jsonOk({
        expression,
        variables: variables ?? null,
        result: serializeMathResult(raw),
      });
    }),
  );
}

/**
 * mathjs returns Matrix, Unit, BigNumber etc. — convert to plain JSON.
 * Numbers and booleans pass through unchanged so consumers can do
 * structured comparisons without re-parsing.
 */
function serializeMathResult(v: unknown): unknown {
  if (typeof v === "number" || typeof v === "boolean" || v === null) {
    return v;
  }
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(serializeMathResult);
  // Matrix → array
  const asMatrix = v as { toArray?: () => unknown };
  if (typeof asMatrix.toArray === "function") {
    return serializeMathResult(asMatrix.toArray());
  }
  // BigNumber, Unit, Complex etc. all expose toString
  const asStringable = v as { toString?: () => string };
  if (typeof asStringable.toString === "function") {
    return asStringable.toString();
  }
  return String(v);
}
