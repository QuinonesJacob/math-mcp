/**
 * Unit conversion via mathjs. Handles physical units (length, mass,
 * volume, temperature, time, energy, …) and SI prefixes. Wrapped as a
 * single named tool so Claude doesn't have to remember mathjs's
 * "X unit to other_unit" string syntax.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { math } from "../engine.js";
import { jsonOk, withToolErrors } from "../helpers.js";

export function registerUnitsTool(server: McpServer): void {
  server.tool(
    "convert_units",
    "Convert a numeric value between physical units (length, mass, volume, temperature, time, energy, pressure, …). Examples: convert_units(5, 'inch', 'cm') → 12.7, convert_units(100, 'km/h', 'mph') → 62.14, convert_units(32, 'fahrenheit', 'celsius') → 0. Returns the converted numeric value and the canonical unit string.",
    {
      value: z.number().describe("Numeric quantity in the source unit."),
      from: z
        .string()
        .min(1)
        .describe("Source unit, e.g. 'inch', 'km/h', 'fahrenheit', 'kJ'."),
      to: z
        .string()
        .min(1)
        .describe("Target unit. Must be dimensionally compatible with `from`."),
    },
    withToolErrors(async ({ value, from, to }) => {
      const expression = `${value} ${from} to ${to}`;
      const result = math.evaluate(expression);
      // mathjs Unit object: pull out the number + canonical unit string
      const asUnit = result as {
        toNumber?: (u: string) => number;
        toString?: () => string;
      };
      const converted = asUnit.toNumber ? asUnit.toNumber(to) : Number(result);
      return jsonOk({
        from: { value, unit: from },
        to: { value: converted, unit: to },
        formatted: asUnit.toString ? asUnit.toString() : String(result),
      });
    }),
  );
}
