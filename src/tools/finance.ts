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
 * NPV uses the "include year-0, undiscounted" convention (intuitive,
 * matches scipy and what most people mean when they pass a cashflow
 * series). Note: this is the OPPOSITE of Excel's NPV() which discounts
 * every value by one period — Excel users typically write
 * `=NPV(rate, c1:cN) + c0` to get this behavior. The convention used
 * here returns the same number directly.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { jsonOk, withToolErrors } from "../helpers.js";

const TYPE_FLAG = z.union([z.literal(0), z.literal(1)]).optional();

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
    "Net present value of a cashflow series at a fixed discount rate. Cashflows[0] is the period-0 outlay, NOT discounted; cashflows[1] is discounted by 1+rate, cashflows[2] by (1+rate)^2, etc. Use a positive number for inflows and negative for outflows. Example: $10k investment returning $3k/year for 5y at 10% → finance_npv(0.10, [-10000, 3000, 3000, 3000, 3000, 3000]) returns about 1372 (project adds value). Note: differs from Excel's NPV() which discounts every value — see CLAUDE.md.",
    {
      rate: z.number().describe("Per-period discount rate (decimal)."),
      cashflows: z
        .array(z.number())
        .min(1)
        .describe("Cash flows starting at period 0."),
    },
    withToolErrors(async ({ rate, cashflows }) => {
      const value = npv(rate, cashflows);
      return jsonOk({ value, inputs: { rate, cashflows } });
    }),
  );

  server.tool(
    "finance_irr",
    "Internal rate of return: the discount rate at which the NPV of the cashflow series equals zero. Cashflows must contain at least one positive and one negative value. Newton-Raphson solver, defaults to a 0.1 starting guess. Returns the rate plus the iteration count for diagnostics. Throws if no convergence within 100 iterations.",
    {
      cashflows: z.array(z.number()).min(2),
      guess: z.number().optional().describe("Initial guess (default 0.1)."),
    },
    withToolErrors(async ({ cashflows, guess = 0.1 }) => {
      const { rate, iterations } = irr(cashflows, guess);
      return jsonOk({ value: rate, iterations, inputs: { cashflows, guess } });
    }),
  );

  server.tool(
    "finance_xirr",
    "IRR for cashflows on irregular dates (vs. finance_irr's evenly-spaced periods). Pass dates as ISO strings; the first date is the reference point. Used for real-world portfolios where deposits and withdrawals don't land on tidy intervals.",
    {
      cashflows: z.array(z.number()).min(2),
      dates: z
        .array(z.string())
        .min(2)
        .describe("ISO date strings, same length as cashflows."),
      guess: z.number().optional(),
    },
    withToolErrors(async ({ cashflows, dates, guess = 0.1 }) => {
      const { rate, iterations } = xirr(cashflows, dates, guess);
      return jsonOk({
        value: rate,
        iterations,
        inputs: { cashflows, dates, guess },
      });
    }),
  );

  server.tool(
    "finance_nper",
    "Excel-compatible NPER: number of periods needed to pay off a loan or reach a savings target. Example: paying $200/month into a 5% account starting from $10k → finance_nper(0.05/12, -200, 10000) returns about 56 months.",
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
    "Excel-compatible RATE: solves the TVM equation for the per-period interest rate, given everything else. Newton-Raphson solver. Use this to back out an effective rate from a known payment schedule.",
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
    return -(pvAmount + fvAmount) / pmtAmount;
  }
  const adjPmt = pmtAmount * (1 + rate * type);
  const numer = adjPmt - fvAmount * rate;
  const denom = adjPmt + pvAmount * rate;
  if (numer / denom <= 0) {
    throw new Error(
      "nper has no real solution for the given inputs — check signs (outflows should be negative).",
    );
  }
  return Math.log(numer / denom) / Math.log(1 + rate);
}

function npv(rate: number, cashflows: number[]): number {
  let total = 0;
  for (let i = 0; i < cashflows.length; i++) {
    total += cashflows[i]! / Math.pow(1 + rate, i);
  }
  return total;
}

function irr(
  cashflows: number[],
  guess: number,
  maxIter = 100,
  tol = 1e-7,
): { rate: number; iterations: number } {
  let r = guess;
  for (let i = 0; i < maxIter; i++) {
    let f = 0;
    let df = 0;
    for (let t = 0; t < cashflows.length; t++) {
      const denom = Math.pow(1 + r, t);
      f += cashflows[t]! / denom;
      df += (-t * cashflows[t]!) / Math.pow(1 + r, t + 1);
    }
    if (Math.abs(f) < tol) return { rate: r, iterations: i };
    if (df === 0) break;
    const next = r - f / df;
    if (!Number.isFinite(next)) break;
    r = next;
  }
  throw new Error(
    `IRR did not converge within ${maxIter} iterations (last estimate: ${r}). Try a different guess.`,
  );
}

function xirr(
  cashflows: number[],
  dates: string[],
  guess: number,
  maxIter = 100,
  tol = 1e-7,
): { rate: number; iterations: number } {
  if (cashflows.length !== dates.length) {
    throw new Error(
      `cashflows and dates must have the same length (got ${cashflows.length} and ${dates.length})`,
    );
  }
  const t0 = new Date(dates[0]!).getTime();
  if (Number.isNaN(t0)) {
    throw new Error(`invalid first date: ${dates[0]}`);
  }
  const yearFractions: number[] = [];
  for (let i = 0; i < dates.length; i++) {
    const t = new Date(dates[i]!).getTime();
    if (Number.isNaN(t)) {
      throw new Error(`invalid date at index ${i}: ${dates[i]}`);
    }
    yearFractions.push((t - t0) / (365.25 * 86400 * 1000));
  }

  let r = guess;
  for (let i = 0; i < maxIter; i++) {
    let f = 0;
    let df = 0;
    for (let k = 0; k < cashflows.length; k++) {
      const t = yearFractions[k]!;
      f += cashflows[k]! / Math.pow(1 + r, t);
      df += (-t * cashflows[k]!) / Math.pow(1 + r, t + 1);
    }
    if (Math.abs(f) < tol) return { rate: r, iterations: i };
    if (df === 0) break;
    const next = r - f / df;
    if (!Number.isFinite(next)) break;
    r = next;
  }
  throw new Error(
    `XIRR did not converge within ${maxIter} iterations (last estimate: ${r}). Try a different guess.`,
  );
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
  const tvmF = (r: number): number => {
    if (Math.abs(r) < 1e-14) {
      return pvAmount + pmtAmount * nperVal + fvAmount;
    }
    const pvif = Math.pow(1 + r, nperVal);
    const annuity = ((pvif - 1) / r) * (1 + r * type);
    return pvAmount * pvif + pmtAmount * annuity + fvAmount;
  };

  let r = guess;
  const h = 1e-7;
  for (let i = 0; i < maxIter; i++) {
    const f = tvmF(r);
    if (Math.abs(f) < tol) return { rate: r, iterations: i };
    const df = (tvmF(r + h) - f) / h;
    if (df === 0) break;
    const next = r - f / df;
    if (!Number.isFinite(next)) break;
    r = next;
  }
  throw new Error(
    `rate did not converge within ${maxIter} iterations (last estimate: ${r}). Try a different guess.`,
  );
}
