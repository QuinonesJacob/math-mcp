/**
 * Excel-compatible financial functions, implemented from the documented
 * time-value-of-money equation rather than wrapping any third-party
 * library. This is the actual differentiator vs "ask Claude to write
 * Python" — Claude routinely gets PMT sign conventions wrong.
 *
 * Convention (matches Excel / Google Sheets):
 *   Outflows are negative, inflows positive.
 *   Loan with PV=400000 → PMT comes back negative (you pay it).
 *   Savings goal with FV=1_000_000 → PV/PMT come back negative.
 *
 * The TVM equation:
 *   PV·(1+r)^n + PMT·(1 + r·type)·((1+r)^n - 1)/r + FV = 0
 *
 * For r = 0:
 *   PV + PMT·n + FV = 0
 *
 * `type` = 0 means payments at end of period (default), 1 means start.
 *
 * NPV: this module exposes BOTH conventions as separate tools.
 * - `finance_npv` includes period-0 in the cashflows array
 *   undiscounted (matches scipy / numpy_financial).
 * - `finance_npv_excel` discounts every value by one period
 *   (matches Excel's NPV() literally).
 * Reviewer note: defaulting to one convention with a description-only
 * caveat is skim-fragile. Two clearly-named tools makes the choice
 * explicit at the call site.
 *
 * Solver design (IRR, XIRR, RATE):
 *   Newton-Raphson is fast on well-behaved inputs but fragile when
 *   the function is non-monotonic (multiple sign changes in
 *   cashflows) or far from a root. We:
 *     1. Validate inputs up front (sign-change check for IRR/XIRR;
 *        rate=pmt=0 check for NPER).
 *     2. Try Newton-Raphson with the user's guess.
 *     3. Fall back to bisection on a bracketed interval if Newton
 *        fails to converge or diverges.
 *   The result includes which method actually converged so callers
 *   can spot ambiguous cashflow series.
 *
 * Day-count basis (XIRR):
 *   Uses 365 (actual/365), matching Excel's documented XIRR. The old
 *   implementation used 365.25 (Julian year) which is slightly more
 *   astronomically accurate but ~0.07% off Excel and breaks the
 *   "Excel-compatible" framing.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { jsonOk, withToolErrors } from "../helpers.js";

const TYPE_FLAG = z.union([z.literal(0), z.literal(1)]).optional();

/** ISO 8601 date validator. Must match YYYY-MM-DD or full ISO datetime.
 *  Avoids JS Date's locale-dependent parsing of strings like "01/02/2024". */
const ISO_DATE = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/,
    {
      message:
        "expected ISO 8601 date (YYYY-MM-DD or full datetime); got something else",
    },
  );

export function registerFinanceTools(server: McpServer): void {
  server.tool(
    "finance_pmt",
    "Excel-compatible PMT: periodic payment for a loan or annuity at fixed rate. Inputs: per-period rate (annual_rate/12 for monthly), number of periods, present value, optional future value (default 0), optional `type` (0=end of period default, 1=beginning). Sign convention: a $400k mortgage at 6.5%/yr over 30y → finance_pmt(0.065/12, 360, 400000) returns about -2528.27 (negative = you pay this each month).",
    {
      rate: z.number().describe("Per-period interest rate (decimal)."),
      nper: z
        .number()
        .int()
        .positive()
        .describe("Total number of payment periods."),
      pv: z.number().describe("Present value (loan amount; positive)."),
      fv: z.number().optional().describe("Future value (default 0)."),
      type: TYPE_FLAG.describe("0=end of period (default), 1=beginning."),
    },
    withToolErrors(async ({ rate, nper, pv, fv = 0, type = 0 }) => {
      const value = pmt(rate, nper, pv, fv, type);
      return jsonOk({ value, inputs: { rate, nper, pv, fv, type } });
    }),
  );

  server.tool(
    "finance_fv",
    "Excel-compatible FV: future value of an annuity given fixed rate, number of periods, and recurring payment. Optional present value (default 0). Example: saving $500/month for 30y at 7% APR → finance_fv(0.07/12, 360, -500) returns about 610k (positive = you receive this).",
    {
      rate: z.number(),
      nper: z.number().int().positive(),
      pmt: z.number().describe("Per-period payment (negative if outflow)."),
      pv: z.number().optional(),
      type: TYPE_FLAG,
    },
    withToolErrors(async ({ rate, nper, pmt: pmtAmount, pv = 0, type = 0 }) => {
      const value = fv(rate, nper, pmtAmount, pv, type);
      return jsonOk({ value, inputs: { rate, nper, pmt: pmtAmount, pv, type } });
    }),
  );

  server.tool(
    "finance_pv",
    "Excel-compatible PV: present value of a series of equal future payments + optional terminal value, discounted at fixed rate. Returns what the future cash flows are worth today. Example: how much loan can $500/month for 5y at 8% APR support → finance_pv(0.08/12, 60, -500) returns about 24,590.",
    {
      rate: z.number(),
      nper: z.number().int().positive(),
      pmt: z.number(),
      fv: z.number().optional(),
      type: TYPE_FLAG,
    },
    withToolErrors(async ({ rate, nper, pmt: pmtAmount, fv: fvAmount = 0, type = 0 }) => {
      const value = pv(rate, nper, pmtAmount, fvAmount, type);
      return jsonOk({
        value,
        inputs: { rate, nper, pmt: pmtAmount, fv: fvAmount, type },
      });
    }),
  );

  server.tool(
    "finance_npv",
    "Net present value (scipy / numpy_financial convention). cashflows[0] is the period-0 outlay, NOT discounted; cashflows[1] is discounted by 1+rate, cashflows[2] by (1+rate)^2, etc. Use a positive number for inflows and negative for outflows. Example: $10k investment returning $3k/year for 5y at 10% → finance_npv(0.10, [-10000, 3000, 3000, 3000, 3000, 3000]) returns about 1372 (project adds value). For literal Excel NPV() behavior, use `finance_npv_excel` instead.",
    {
      rate: z.number().describe("Per-period discount rate (decimal)."),
      cashflows: z
        .array(z.number())
        .min(1)
        .describe("Cash flows starting at period 0 (undiscounted)."),
    },
    withToolErrors(async ({ rate, cashflows }) => {
      const value = npv(rate, cashflows);
      return jsonOk({ value, inputs: { rate, cashflows }, convention: "scipy" });
    }),
  );

  server.tool(
    "finance_npv_excel",
    "Net present value matching Excel's NPV() exactly. EVERY cashflow is discounted by at least one period — cashflows[0] is divided by (1+rate), cashflows[1] by (1+rate)^2, etc. If your project has a period-0 initial investment, do NOT pass it as cashflows[0]; either subtract it from the result or use `finance_npv` (which treats cashflows[0] as undiscounted). Example: =NPV(0.10, 3000, 3000, 3000, 3000, 3000) - 10000 in Excel → finance_npv_excel(0.10, [3000, 3000, 3000, 3000, 3000]) - 10000 here.",
    {
      rate: z.number(),
      cashflows: z
        .array(z.number())
        .min(1)
        .describe("Cash flows for periods 1..N (each discounted)."),
    },
    withToolErrors(async ({ rate, cashflows }) => {
      const value = npvExcel(rate, cashflows);
      return jsonOk({ value, inputs: { rate, cashflows }, convention: "excel" });
    }),
  );

  server.tool(
    "finance_irr",
    "Internal rate of return: the discount rate at which the NPV of the cashflow series equals zero. Cashflows MUST contain at least one positive and one negative value (validated up front). Solver: tries Newton-Raphson from your `guess`; falls back to bisection on a bracketed interval if Newton diverges. Returns `method: 'newton' | 'bisection'` so you can spot ambiguous series. For cashflows with multiple sign changes, multiple roots may exist — the solver returns one of them, not necessarily the economically meaningful one.",
    {
      cashflows: z.array(z.number()).min(2),
      guess: z.number().optional().describe("Initial guess (default 0.1)."),
    },
    withToolErrors(async ({ cashflows, guess = 0.1 }) => {
      const result = irr(cashflows, guess);
      return jsonOk({
        value: result.rate,
        iterations: result.iterations,
        method: result.method,
        inputs: { cashflows, guess },
      });
    }),
  );

  server.tool(
    "finance_xirr",
    "IRR for cashflows on irregular dates (vs. finance_irr's evenly-spaced periods). Pass dates as ISO 8601 strings (YYYY-MM-DD or full datetime); the first date is the reference point. Day-count basis is actual/365 to match Excel's documented XIRR. Same Newton-then-bisection solver as finance_irr.",
    {
      cashflows: z.array(z.number()).min(2),
      dates: z
        .array(ISO_DATE)
        .min(2)
        .describe("ISO 8601 date strings, same length as cashflows."),
      guess: z.number().optional(),
    },
    withToolErrors(async ({ cashflows, dates, guess = 0.1 }) => {
      const result = xirr(cashflows, dates, guess);
      return jsonOk({
        value: result.rate,
        iterations: result.iterations,
        method: result.method,
        inputs: { cashflows, dates, guess },
      });
    }),
  );

  server.tool(
    "finance_nper",
    "Excel-compatible NPER: number of periods needed to pay off a loan or reach a savings target. Example: paying $200/month into a 5% account starting from $10k → finance_nper(0.05/12, -200, 10000) returns about 56 months. Validates that rate and pmt are not both zero (no payment with no growth → no progress).",
    {
      rate: z.number(),
      pmt: z.number(),
      pv: z.number(),
      fv: z.number().optional(),
      type: TYPE_FLAG,
    },
    withToolErrors(async ({ rate, pmt: pmtAmount, pv: pvAmount, fv: fvAmount = 0, type = 0 }) => {
      const value = nper(rate, pmtAmount, pvAmount, fvAmount, type);
      return jsonOk({
        value,
        inputs: { rate, pmt: pmtAmount, pv: pvAmount, fv: fvAmount, type },
      });
    }),
  );

  server.tool(
    "finance_rate",
    "Excel-compatible RATE: solves the TVM equation for the per-period interest rate, given everything else. Newton-Raphson with an analytic derivative (not a numeric finite difference — important because typical monthly rates of ~0.005 are below the noise floor of h=1e-7 numeric diffs). Use this to back out an effective rate from a known payment schedule.",
    {
      nper: z.number().int().positive(),
      pmt: z.number(),
      pv: z.number(),
      fv: z.number().optional(),
      type: TYPE_FLAG,
      guess: z.number().optional(),
    },
    withToolErrors(async ({
      nper: nperVal,
      pmt: pmtAmount,
      pv: pvAmount,
      fv: fvAmount = 0,
      type = 0,
      guess = 0.1,
    }) => {
      const { rate, iterations } = rate_(
        nperVal,
        pmtAmount,
        pvAmount,
        fvAmount,
        type,
        guess,
      );
      return jsonOk({
        value: rate,
        iterations,
        inputs: { nper: nperVal, pmt: pmtAmount, pv: pvAmount, fv: fvAmount, type, guess },
      });
    }),
  );
}

/* ---------- pure financial math ---------- */

function pmt(
  rate: number,
  nper: number,
  pv: number,
  fv: number,
  type: 0 | 1,
): number {
  if (rate === 0) {
    return -(pv + fv) / nper;
  }
  const pvif = Math.pow(1 + rate, nper);
  return -(rate * (pv * pvif + fv)) / ((1 + rate * type) * (pvif - 1));
}

function fv(
  rate: number,
  nper: number,
  pmtAmount: number,
  pv: number,
  type: 0 | 1,
): number {
  if (rate === 0) {
    return -(pv + pmtAmount * nper);
  }
  const pvif = Math.pow(1 + rate, nper);
  return -(pv * pvif + (pmtAmount * (1 + rate * type) * (pvif - 1)) / rate);
}

function pv(
  rate: number,
  nper: number,
  pmtAmount: number,
  fvAmount: number,
  type: 0 | 1,
): number {
  if (rate === 0) {
    return -(fvAmount + pmtAmount * nper);
  }
  const pvif = Math.pow(1 + rate, nper);
  return (
    -(fvAmount + (pmtAmount * (1 + rate * type) * (pvif - 1)) / rate) / pvif
  );
}

function nper(
  rate: number,
  pmtAmount: number,
  pvAmount: number,
  fvAmount: number,
  type: 0 | 1,
): number {
  if (rate === 0) {
    if (pmtAmount === 0) {
      throw new Error(
        "finance_nper: rate and pmt cannot both be zero — there's no growth and no payment, so the target is unreachable.",
      );
    }
    return -(pvAmount + fvAmount) / pmtAmount;
  }
  const adjPmt = pmtAmount * (1 + rate * type);
  const numer = adjPmt - fvAmount * rate;
  const denom = adjPmt + pvAmount * rate;
  if (denom === 0 || numer / denom <= 0) {
    throw new Error(
      "finance_nper has no real solution for the given inputs — check signs (outflows should be negative).",
    );
  }
  return Math.log(numer / denom) / Math.log(1 + rate);
}

/** scipy / numpy_financial convention: cashflows[0] undiscounted. */
function npv(rate: number, cashflows: number[]): number {
  let total = 0;
  for (let i = 0; i < cashflows.length; i++) {
    total += cashflows[i]! / Math.pow(1 + rate, i);
  }
  return total;
}

/** Excel NPV() convention: every cashflow discounted by at least one period. */
function npvExcel(rate: number, cashflows: number[]): number {
  let total = 0;
  for (let i = 0; i < cashflows.length; i++) {
    total += cashflows[i]! / Math.pow(1 + rate, i + 1);
  }
  return total;
}

/* ---------- IRR / XIRR / RATE solvers ---------- */

interface SolverResult {
  rate: number;
  iterations: number;
  method: "newton" | "bisection";
}

function irr(cashflows: number[], guess: number): SolverResult {
  validateSignChange(cashflows, "finance_irr");

  const f = (r: number): number => {
    let total = 0;
    for (let t = 0; t < cashflows.length; t++) {
      total += cashflows[t]! / Math.pow(1 + r, t);
    }
    return total;
  };
  const df = (r: number): number => {
    let total = 0;
    for (let t = 1; t < cashflows.length; t++) {
      total -= (t * cashflows[t]!) / Math.pow(1 + r, t + 1);
    }
    return total;
  };

  return solveRoot(f, df, guess, "finance_irr");
}

function xirr(
  cashflows: number[],
  dates: string[],
  guess: number,
): SolverResult {
  if (cashflows.length !== dates.length) {
    throw new Error(
      `cashflows and dates must have the same length (got ${cashflows.length} and ${dates.length})`,
    );
  }
  validateSignChange(cashflows, "finance_xirr");

  const t0 = Date.parse(dates[0]!);
  if (Number.isNaN(t0)) {
    throw new Error(`finance_xirr: invalid first date: ${dates[0]}`);
  }
  // 365-day year matches Excel's documented actual/365 basis.
  const yearFractions: number[] = [];
  for (let i = 0; i < dates.length; i++) {
    const t = Date.parse(dates[i]!);
    if (Number.isNaN(t)) {
      throw new Error(
        `finance_xirr: invalid date at index ${i}: ${dates[i]}`,
      );
    }
    yearFractions.push((t - t0) / (365 * 86400 * 1000));
  }

  const f = (r: number): number => {
    let total = 0;
    for (let k = 0; k < cashflows.length; k++) {
      total += cashflows[k]! / Math.pow(1 + r, yearFractions[k]!);
    }
    return total;
  };
  const df = (r: number): number => {
    let total = 0;
    for (let k = 0; k < cashflows.length; k++) {
      const t = yearFractions[k]!;
      if (t === 0) continue;
      total -= (t * cashflows[k]!) / Math.pow(1 + r, t + 1);
    }
    return total;
  };

  return solveRoot(f, df, guess, "finance_xirr");
}

function rate_(
  nperVal: number,
  pmtAmount: number,
  pvAmount: number,
  fvAmount: number,
  type: 0 | 1,
  guess: number,
  maxIter = 100,
  tol = 1e-7,
): { rate: number; iterations: number } {
  // Closed-form TVM equation and its analytic derivative.
  //   f(r) = pv·(1+r)^n + pmt·(1+r·type)·((1+r)^n - 1)/r + fv
  //
  // Let A = (1+r)^n, B = 1 + r·type, C = (A-1)/r.
  //   f(r) = pv·A + pmt·B·C + fv
  //   dA/dr = n·(1+r)^(n-1)
  //   dB/dr = type
  //   dC/dr = [r·dA - (A-1)] / r²
  //   df/dr = pv·dA + pmt·(B·dC/dr + C·type)
  //
  // The r → 0 case has 0/0 in C; Taylor-expand to:
  //   f(0)   = pv + pmt·n + fv
  //   df/dr at 0 = pv·n + pmt·n·type + pmt·n·(n-1)/2
  const tvmF = (r: number): number => {
    if (Math.abs(r) < 1e-14) {
      return pvAmount + pmtAmount * nperVal + fvAmount;
    }
    const A = Math.pow(1 + r, nperVal);
    const annuity = ((A - 1) / r) * (1 + r * type);
    return pvAmount * A + pmtAmount * annuity + fvAmount;
  };
  const tvmDf = (r: number): number => {
    if (Math.abs(r) < 1e-14) {
      return (
        pvAmount * nperVal +
        pmtAmount * nperVal * type +
        (pmtAmount * nperVal * (nperVal - 1)) / 2
      );
    }
    const A = Math.pow(1 + r, nperVal);
    const dA = nperVal * Math.pow(1 + r, nperVal - 1);
    const C = (A - 1) / r;
    const dC = (r * dA - (A - 1)) / (r * r);
    const B = 1 + r * type;
    return pvAmount * dA + pmtAmount * (B * dC + C * type);
  };

  let r = guess;
  for (let i = 0; i < maxIter; i++) {
    const f = tvmF(r);
    if (Math.abs(f) < tol) return { rate: r, iterations: i };
    const df = tvmDf(r);
    if (df === 0) break;
    const next = r - f / df;
    if (!Number.isFinite(next)) break;
    r = next;
  }
  throw new Error(
    `finance_rate did not converge within ${maxIter} iterations (last estimate: ${r}). Try a different guess.`,
  );
}

/* ---------- shared root-finding helpers ---------- */

function validateSignChange(cashflows: number[], toolName: string): void {
  let hasPositive = false;
  let hasNegative = false;
  for (const cf of cashflows) {
    if (cf > 0) hasPositive = true;
    else if (cf < 0) hasNegative = true;
    if (hasPositive && hasNegative) return;
  }
  throw new Error(
    `${toolName}: cashflows must contain at least one positive and one negative value (got all ${
      hasPositive ? "positive" : "negative"
    } / zero). Without a sign change there is no IRR to solve for.`,
  );
}

/**
 * Try Newton-Raphson, then fall back to bisection on a bracketed
 * interval. Returns whichever method actually found the root, plus
 * the iteration count for diagnostics.
 *
 * Bisection is slower but always converges given a bracket. We probe
 * a fixed sweep of rates from -0.99 to 100 looking for a sign change;
 * if no sign change is found, the cashflow series has no real root in
 * that range and we throw.
 */
function solveRoot(
  f: (r: number) => number,
  df: (r: number) => number,
  guess: number,
  toolName: string,
  maxIter = 100,
  tol = 1e-7,
): SolverResult {
  // Phase 1 — Newton-Raphson.
  let r = guess;
  for (let i = 0; i < maxIter; i++) {
    const fv = f(r);
    if (Number.isFinite(fv) && Math.abs(fv) < tol) {
      return { rate: r, iterations: i, method: "newton" };
    }
    const dfv = df(r);
    if (!Number.isFinite(fv) || !Number.isFinite(dfv) || dfv === 0) break;
    const next = r - fv / dfv;
    if (!Number.isFinite(next) || next <= -1) break;
    r = next;
  }

  // Phase 2 — bisection. Find a bracketing interval.
  const bracket = findBracket(f);
  if (!bracket) {
    throw new Error(
      `${toolName}: Newton-Raphson did not converge from guess ${guess} and no bracketing interval was found in [-0.99, 100]. The cashflows may have multiple roots, no real root, or be ill-conditioned.`,
    );
  }
  return bisect(f, bracket[0], bracket[1], maxIter, tol);
}

function findBracket(f: (r: number) => number): [number, number] | null {
  // Fixed sweep covering most realistic IRRs (-99% to 10000%).
  const probes = [
    -0.99, -0.75, -0.5, -0.25, -0.1, -0.05, -0.01, 0, 0.01, 0.05,
    0.1, 0.15, 0.2, 0.3, 0.5, 1, 2, 5, 10, 25, 100,
  ];
  for (let i = 0; i < probes.length - 1; i++) {
    const a = probes[i]!;
    const b = probes[i + 1]!;
    const fa = f(a);
    const fb = f(b);
    if (Number.isFinite(fa) && Number.isFinite(fb) && fa * fb < 0) {
      return [a, b];
    }
  }
  return null;
}

function bisect(
  f: (r: number) => number,
  aIn: number,
  bIn: number,
  maxIter: number,
  tol: number,
): SolverResult {
  let a = aIn;
  let b = bIn;
  let fa = f(a);
  for (let i = 0; i < maxIter; i++) {
    const mid = (a + b) / 2;
    const fmid = f(mid);
    if (!Number.isFinite(fmid)) {
      throw new Error(`bisection: f(${mid}) is not finite`);
    }
    if (Math.abs(fmid) < tol || (b - a) / 2 < tol) {
      return { rate: mid, iterations: i, method: "bisection" };
    }
    if (fa * fmid < 0) {
      b = mid;
    } else {
      a = mid;
      fa = fmid;
    }
  }
  return { rate: (a + b) / 2, iterations: maxIter, method: "bisection" };
}
