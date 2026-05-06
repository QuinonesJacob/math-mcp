/**
 * The meta-tool. Lets Claude browse what's available inside `calculate`
 * before guessing at function names. Returns either:
 *
 *   - the curated catalog (no args): { categories: { name: count }, total }
 *   - a category's functions (`category` arg)
 *   - a search across every callable mathjs name (`search` arg)
 *   - both (filter category list by search term)
 *
 * Useful when Claude is asked something it doesn't have crisp recall on
 * — set operations, matrix decompositions, special functions. The
 * 14 named tools cover the common cases deterministically; this is the
 * discovery surface for everything else.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { math } from "../engine.js";
import { jsonOk, withToolErrors } from "../helpers.js";

/**
 * Curated category → function list. Mirrors mathjs's docs grouping.
 * Hardcoded because mathjs doesn't ship a programmatic categorization
 * and "all keys of math" mixes 250+ symbols (functions, constants,
 * factories) without grouping.
 */
const CATEGORIES: Record<string, string[]> = {
  arithmetic: [
    "abs", "add", "ceil", "cbrt", "cube", "divide", "exp", "expm1", "fix",
    "floor", "gcd", "hypot", "lcm", "log", "log10", "log2", "log1p",
    "mod", "multiply", "norm", "nthRoot", "pow", "round", "sign",
    "sqrt", "square", "subtract", "unaryMinus", "unaryPlus", "xgcd",
  ],
  algebra: [
    "derivative", "rationalize", "simplify", "simplifyConstant",
    "simplifyCore", "polynomialRoot", "resolve", "symbolicEqual",
    "leafCount",
  ],
  statistics: [
    "mean", "median", "mode", "std", "variance", "mad", "quantileSeq",
    "min", "max", "sum", "prod", "cumsum", "corr",
  ],
  trigonometry: [
    "sin", "cos", "tan", "asin", "acos", "atan", "atan2",
    "sinh", "cosh", "tanh", "asinh", "acosh", "atanh",
    "sec", "csc", "cot", "asec", "acsc", "acot",
    "sech", "csch", "coth", "asech", "acsch", "acoth",
  ],
  matrix: [
    "det", "inv", "transpose", "ctranspose", "trace", "eigs", "lup",
    "qr", "lusolve", "usolve", "lsolve", "kron", "diag", "identity",
    "ones", "zeros", "range", "size", "reshape", "resize", "flatten",
    "concat", "subset", "row", "column",
  ],
  complex: ["re", "im", "conj", "arg"],
  logical: [
    "and", "or", "not", "xor", "equal", "deepEqual", "larger",
    "smaller", "largerEq", "smallerEq", "unequal", "compare",
  ],
  probability: [
    "combinations", "combinationsWithRep", "permutations", "factorial",
    "multinomial", "gamma", "lgamma", "beta", "pickRandom", "random",
    "randomInt",
  ],
  bitwise: [
    "bitAnd", "bitOr", "bitXor", "bitNot", "leftShift",
    "rightArithShift", "rightLogShift",
  ],
  units: ["unit", "to", "createUnit", "splitUnit"],
  sets: [
    "setUnion", "setIntersect", "setDifference", "setSymDifference",
    "setIsSubset", "setSize", "setDistinct", "setMultiplicity",
    "setCartesian", "setPowerset",
  ],
  type_utilities: [
    "isPrime", "isInteger", "isNumeric", "isPositive", "isNegative",
    "isZero", "isNaN", "typeOf", "number", "string", "boolean",
    "bignumber", "fraction", "complex", "matrix",
  ],
  formatting: ["format", "print", "hex", "bin", "oct", "to"],
  special: ["erf", "factorial", "gamma"],
};

export function registerDiscoverTool(server: McpServer): void {
  server.tool(
    "list_functions",
    "Browse the mathjs functions reachable through `calculate(expression)`. With no arguments, returns the catalog index (categories + counts). Pass `category` (e.g. 'matrix', 'sets', 'probability') for that category's function list, or `search` to grep every callable name. Use this when you're not sure if mathjs supports an operation — saves a guess inside `calculate`.",
    {
      category: z
        .enum([
          "arithmetic",
          "algebra",
          "statistics",
          "trigonometry",
          "matrix",
          "complex",
          "logical",
          "probability",
          "bitwise",
          "units",
          "sets",
          "type_utilities",
          "formatting",
          "special",
        ])
        .optional()
        .describe("Filter by category. Omit to list categories."),
      search: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Substring filter applied to function names (case-insensitive).",
        ),
    },
    withToolErrors(async ({ category, search }) => {
      // No filters → return catalog index.
      if (!category && !search) {
        const index: Record<string, number> = {};
        let total = 0;
        for (const [cat, fns] of Object.entries(CATEGORIES)) {
          index[cat] = fns.length;
          total += fns.length;
        }
        return jsonOk({
          mode: "index",
          categories: index,
          total,
          note: "Pass `category` for that category's functions, `search` for a name filter, or both.",
        });
      }

      // Build candidate list.
      let candidates: string[];
      let scope: string;
      if (category) {
        candidates = CATEGORIES[category] ?? [];
        scope = `category:${category}`;
      } else {
        // Search all callable mathjs names.
        const mathDict = math as unknown as Record<string, unknown>;
        candidates = Object.keys(mathDict).filter(
          (k) => typeof mathDict[k] === "function",
        );
        scope = "all";
      }

      // Apply search filter.
      if (search) {
        const needle = search.toLowerCase();
        candidates = candidates.filter((n) => n.toLowerCase().includes(needle));
      }

      candidates.sort();
      return jsonOk({
        mode: "list",
        scope,
        category: category ?? null,
        search: search ?? null,
        count: candidates.length,
        functions: candidates,
      });
    }),
  );
}
