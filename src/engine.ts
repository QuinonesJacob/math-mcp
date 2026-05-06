/**
 * Shared mathjs instance. Used by `calculate` (full expression eval),
 * `convert_units` (unit math), and `list_functions` (catalog discovery).
 * Domain-specific tools (finance, stats) implement their own logic
 * without going through mathjs so behavior matches Excel/scipy
 * conventions exactly.
 *
 * Defensive lockdown: `import` and `createUnit` are extension hooks
 * that aren't part of normal math evaluation. Disable them at import
 * time so a malicious expression — say, one passed in via prompt
 * injection — can't redefine math functions or load arbitrary JS.
 * Modern mathjs already blocks the headline 2017–2020 prototype-walk
 * CVEs, but defense in depth is cheap.
 */

import { all, create, type FactoryFunctionMap } from "mathjs";

// `all` is typed as `FactoryFunctionMap | undefined` in the .d.ts even
// though it's the canonical "import everything" symbol. Cast through
// the named type so we don't need a non-null assertion at every call.
export const math = create(all as FactoryFunctionMap);

math.import(
  {
    import: function (): never {
      throw new Error("import() is disabled in math-mcp expressions.");
    },
    createUnit: function (): never {
      throw new Error("createUnit() is disabled in math-mcp expressions.");
    },
  },
  { override: true },
);
