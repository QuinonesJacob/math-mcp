/**
 * Shared mathjs instance. Used by `calculate` (full expression eval) and
 * `convert_units` (unit math). Domain-specific tools (finance, stats)
 * implement their own logic without going through mathjs so behavior
 * matches Excel/scipy conventions exactly.
 */

import { all, create, type FactoryFunctionMap } from "mathjs";

// `all` is typed as `FactoryFunctionMap | undefined` in the .d.ts even
// though it's the canonical "import everything" symbol. Cast through
// the named type so we don't need a non-null assertion at every call.
export const math = create(all as FactoryFunctionMap);
