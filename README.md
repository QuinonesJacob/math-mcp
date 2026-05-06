# math-mcp

A Claude plugin that exposes math, statistics, finance, and unit
conversions as **15 named MCP tools** — so Claude picks the right
operation from tool descriptions instead of writing expression strings
or guessing at Python sign conventions.

The differentiator is the finance side: Excel-compatible
**PMT / FV / PV / NPV / IRR / XIRR / NPER / RATE**, implemented from
the documented TVM equation, with the right sign conventions baked in.
LLMs routinely flip those signs when asked to write the calc from
scratch. The `calculate` + `list_functions` pair covers everything
else mathjs ships (~250 functions: matrices, sets, complex numbers,
special functions, …).

## Install

Part of [QuinonesJacob/claude-plugins](https://github.com/QuinonesJacob/claude-plugins).

**Claude Code (terminal):**
```bash
claude plugin marketplace add QuinonesJacob/claude-plugins
claude plugin install math-mcp@quinones-claude-plugins
```

**Claude Desktop (GUI):** **+** next to the prompt → **Plugins** → **Add plugin** → paste `QuinonesJacob/claude-plugins` → install math-mcp.

**Cowork:** **Customize** → **Plugins** → **Add plugin** → paste `QuinonesJacob/claude-plugins` → install math-mcp.

No system dependencies. The plugin ships a pre-bundled
`dist/index.js` (~2 MB, self-contained) so the MCP server starts on
the first session — no `pnpm install`, no compile step.

## Tools

### Calculate + discovery (2)

| Tool | Use it for |
|---|---|
| `calculate(expression, variables?)` | Arbitrary mathjs expressions when no domain-specific tool fits. Supports arithmetic, algebra, trig, matrices, set ops, complex numbers, special functions — anything in mathjs (~250 functions). |
| `list_functions(category?, search?)` | Browse the mathjs catalog. With no args: returns category index + counts. With `category`: returns that category's functions. With `search`: greps every callable name. Use this to confirm mathjs supports an operation before guessing inside `calculate`. |

### Finance (8) — Excel-compatible

All financial functions follow Excel/Google Sheets sign conventions:
**outflows negative, inflows positive**.

| Tool | What it solves |
|---|---|
| `finance_pmt(rate, nper, pv, fv?, type?)` | Loan / annuity payment. `pmt(0.065/12, 360, 400000)` → -2528.27 (monthly mortgage). |
| `finance_fv(rate, nper, pmt, pv?, type?)` | Future value of an annuity. `fv(0.07/12, 360, -500)` → ~610k. |
| `finance_pv(rate, nper, pmt, fv?, type?)` | Present value of future cash flows. |
| `finance_npv(rate, cashflows)` | Net present value. **First cashflow is undiscounted (period 0)**, see [convention notes](#npv-convention). |
| `finance_irr(cashflows, guess?)` | Internal rate of return (Newton-Raphson). |
| `finance_xirr(cashflows, dates, guess?)` | IRR for cashflows on irregular dates. |
| `finance_nper(rate, pmt, pv, fv?, type?)` | Number of periods to pay off / accumulate. |
| `finance_rate(nper, pmt, pv, fv?, type?, guess?)` | Solves the TVM equation for the per-period rate. |

### Statistics (4)

| Tool | What it returns |
|---|---|
| `stats_summary(values)` | count, sum, mean, median, std, variance, min, max — all in one call. Sample stats (n-1 denominator). |
| `stats_percentiles(values, percentiles)` | Linear-interpolation percentiles (numpy default / Excel `PERCENTILE.INC`). |
| `stats_correlation(x, y)` | Pearson r plus n, means, std devs of each series. |
| `stats_linear_regression(x, y)` | OLS slope, intercept, r², residual std error. |

### Units (1)

| Tool | What it does |
|---|---|
| `convert_units(value, from, to)` | Physical unit conversions. Length, mass, volume, temperature, time, energy, pressure, etc. |

## Why named tools instead of one `calculate(expression)`?

LLMs choose tools based on descriptions. A single string-based
`calculate` puts the burden on the model to:

1. Remember the underlying DSL syntax (mathjs / Python / SymPy)
2. Know the function signature (`pmt(rate, nper, pv)`? `pmt(pv, rate, nper)`?)
3. Pick the right sign convention

Named tools with structured inputs and rich descriptions push that
work into the schema. Claude calling `finance_pmt(rate=0.065/12,
nper=360, pv=400000)` doesn't have to remember any mathjs syntax — it
gets argument names from the schema and a description that explains
the sign convention. Same arguments produce the same answer every
time.

The tradeoff: less flexibility for novel math. That's why
`calculate` is still here as a fallback — when nothing fits, write a
mathjs expression.

## NPV convention

`finance_npv` uses the "include period-0 in cashflows, undiscounted"
convention:

```
finance_npv(0.10, [-10000, 3000, 3000, 3000, 3000, 3000])
// → 1372.36 (positive — project adds value at 10% discount rate)
```

This matches **scipy.optimize** and most non-Excel literature. Excel's
`NPV()` discounts every value by one period, so Excel users
typically write `=NPV(rate, c1:cN) + c0` to undo the discount on the
initial outlay. This tool does the right thing in one call.

## Examples

```
> What's the monthly payment on a $400k 30-year mortgage at 6.5%?
[finance_pmt(rate=0.065/12, nper=360, pv=400000)] → -2528.27 / month

> If I invest $500/month at 7% APR for 30 years, what do I end up with?
[finance_fv(rate=0.07/12, nper=360, pmt=-500)] → 610,000

> IRR of [-10k, 3k, 4k, 5k]?
[finance_irr(cashflows=[-10000, 3000, 4000, 5000])] → 0.0807

> Mean and 95th percentile of these response times: [120, 200, ...]
[stats_summary, stats_percentiles] → structured stats output

> 100 km/h to mph
[convert_units(value=100, from="km/h", to="mph")] → 62.14 mph
```

## Hacking on it

```bash
git clone https://github.com/QuinonesJacob/math-mcp
cd math-mcp
pnpm install
pnpm typecheck    # tsc --noEmit
pnpm build        # esbuild → dist/index.js (single self-contained bundle)
pnpm dev          # build + run the MCP server (waits for stdio)
```

Architecture:
```
src/
  index.ts             # MCP server entry — registers all tools
  engine.ts            # mathjs instance shared by calculate + units + discover
  helpers.ts           # tool-result wrappers (jsonOk, withToolErrors)
  tools/
    calculate.ts       # the kitchen-sink expression evaluator
    discover.ts        # list_functions — browse the mathjs catalog
    finance.ts         # custom Excel-compat TVM math
    statistics.ts      # custom stats (sample variance, linear-interp percentiles)
    units.ts           # convert_units → mathjs unit math
```

The `dist/` directory is committed because plugin install paths don't
run a build step. Rebuild before any commit that touches `src/`.

## License

MIT
