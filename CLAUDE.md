# Project: math-mcp

A Claude plugin exposing math, finance, statistics, and unit
conversions as **16 named MCP tools**. Excel-compatible TVM math is
the differentiator — LLMs routinely flip sign conventions when asked
to write financial calcs from scratch. `list_functions` is the
discovery tool that lets Claude browse the mathjs catalog before
guessing inside `calculate`.

Solver design: IRR / XIRR validate cashflow sign change up front,
then try Newton-Raphson with the user's guess; if Newton fails to
converge or diverges, they fall back to bisection on a bracketed
interval. The result includes which method actually converged.
finance_rate uses an analytic derivative for Newton-Raphson (numeric
finite differences with h=1e-7 are noisy at typical monthly rates of
~0.005).

Sandbox: `engine.ts` disables mathjs's `import()` and `createUnit()`
extension hooks at startup. They aren't part of normal math
evaluation, and disabling them keeps the surface minimal in case a
hostile expression sneaks in via prompt injection.

Distributed as part of [QuinonesJacob/claude-plugins](https://github.com/QuinonesJacob/claude-plugins).

## Stack
- Node 20 + TypeScript (ESM, Bundler module resolution)
- `@modelcontextprotocol/sdk` — stdio transport
- `mathjs` — engine for `calculate` and `convert_units`
- `zod` — tool input schemas
- `esbuild` — single-file bundle into `dist/index.js`

## Architecture
```
Claude (Code / Desktop / Cowork)  ──stdio──►  dist/index.js (bundled)
                                                  │
                                                  ▼
                                              16 tools:
                                                calculate
                                                list_functions
                                                finance_pmt / fv / pv / npv / npv_excel / irr / xirr / nper / rate
                                                stats_summary / percentiles / correlation / linear_regression
                                                convert_units
```

The MCP server is the only surface. There is no skill layer in this
plugin (resume-studio has skills; this one is just tools). If a future
playbook needs to compose multiple tools, add the skill to the
`claude-plugins` umbrella, not here — keep math-mcp the dumb
capability layer.

## Where things go

- **MCP server entry** → `src/index.ts`. Registers all 14 tools and
  starts the stdio transport. **Don't put tool logic here.**
- **mathjs instance** → `src/engine.ts`. One shared instance.
  `calculate`, `convert_units`, and `list_functions` use it; finance
  and statistics implement their own logic to match Excel/scipy
  conventions exactly.
- **Tool implementations** → `src/tools/<category>.ts`. One file per
  category. Each exports a `register*Tools(server)` function called
  from `index.ts`.
- **Tool helpers** → `src/helpers.ts`. `jsonOk(value)` and
  `withToolErrors(fn)` — same shape as resume-studio's `_helpers.ts`.
- **Plugin manifest** → `.claude-plugin/plugin.json`. Declares the
  MCP server entry path. **Don't add a `SessionStart` hook** — `dist/`
  is committed and self-contained, so no first-run bootstrap is needed.

## Conventions
- File names: `kebab-case.ts`. Type names: `PascalCase`. Vars: `camelCase`.
- Tool names use `<category>_<operation>` (e.g. `finance_pmt`,
  `stats_summary`) so the LLM can group them in its working memory.
  `calculate` and `convert_units` are exceptions — they're singletons
  in their category.
- Tool descriptions are **the contract with the LLM**. They should:
  1. State what the tool does in one sentence
  2. Give a concrete example with inputs + expected output
  3. Call out conventions (sign, order, units)
  4. Tell the model when NOT to use it (e.g. "use finance_pmt for
     loan payments, not calculate")
- Sign conventions follow Excel: outflows negative, inflows positive.
- All variance/std deviation is **sample** (n-1 denominator), matching
  Excel `STDEV.S` and analyst expectations.
- Percentiles use linear interpolation (numpy default / Excel
  `PERCENTILE.INC`).
- `finance_npv` uses the "period-0 undiscounted" convention (matches
  scipy, NOT Excel's `NPV()`). Documented in the tool description and
  the README.

## Build / dev / test
- `pnpm install`        — install deps (esbuild needs postinstall approval; declared in `pnpm.onlyBuiltDependencies`)
- `pnpm typecheck`      — `tsc --noEmit`, no JS output (build is via esbuild)
- `pnpm build`          — `node esbuild.config.mjs` → bundles all of `src/` + node_modules into `dist/index.js`
- `pnpm dev`            — build + run the MCP server (waits for stdio input)

## Where the bundled `dist/` comes in

Plugin install paths (`claude plugin install`) do **not** run a build
step on the cloned repo. The plugin manifest's `mcpServers.math-mcp.args`
points at `${CLAUDE_PLUGIN_ROOT}/dist/index.js` directly. So the
committed bundle IS the runtime — `node_modules/` is never touched on
the user's machine.

This means: **rebuild before every commit that changes `src/`**.
There is no CI doing this for you. If `dist/index.js` lags `src/`,
users get the old behavior with no error.

## Testing the bundle

```bash
pnpm build
node --check dist/index.js                     # syntax check
timeout 2 node dist/index.js 2>&1 | head -3    # should print "[math-mcp] connected via stdio (16 tools)" then time out (server waiting for stdio)
```

For real tool-call testing, use the MCP Inspector or invoke through
Claude Code with the plugin installed locally
(`claude plugin install ./` from the repo root).

## Out of scope
- No cloud LLM API. No `@anthropic-ai/sdk` dependency.
- No symbolic math. mathjs's `simplify` / `derivative` are available
  via `calculate("simplify(...)")` but no dedicated tools — that's
  what Python sympy is for.
- No plotting. Tools return numbers and JSON; plotting belongs in a
  Python REPL or notebook.
- No skills. This is a pure capability plugin.
