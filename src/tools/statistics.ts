/**
 * Statistical summaries on numeric arrays. Custom-implemented (not
 * routed through mathjs.evaluate) so Claude calling `stats_summary` on
 * a real-world dataset gets structured output with named fields, not a
 * single number it has to interpret.
 *
 * Conventions:
 * - Sample standard deviation / variance (n-1 denominator), matching
 *   Excel's STDEV.S and most analyst expectations. Population variants
 *   are not separately exposed; users can compute them via `calculate`.
 * - Median: linear interpolation for even-length arrays.
 * - Percentiles: linear interpolation between adjacent ranks (numpy/Excel
 *   PERCENTILE.INC convention).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { jsonOk, withToolErrors } from "../helpers.js";

export function registerStatisticsTools(server: McpServer): void {
  server.tool(
    "stats_summary",
    "Compute a one-shot summary of a numeric dataset: count, sum, mean, median, sample standard deviation (n-1 denominator), variance, min, and max. Returns all eight values in one call so Claude doesn't have to chain individual stat lookups. Sample variance matches Excel's STDEV.S / VAR.S.",
    {
      values: z
        .array(z.number())
        .min(1)
        .describe("Numeric dataset. At least one value required."),
    },
    withToolErrors(async ({ values }) => jsonOk(summarize(values))),
  );

  server.tool(
    "stats_percentiles",
    "Compute one or more percentiles of a numeric dataset using linear interpolation between adjacent ranks (numpy default / Excel PERCENTILE.INC). Pass percentile values in 0..100. Example: stats_percentiles({ values: [...response_times...], percentiles: [50, 95, 99] }).",
    {
      values: z.array(z.number()).min(1),
      percentiles: z
        .array(z.number().min(0).max(100))
        .min(1)
        .describe("Percentiles to compute, in 0..100."),
    },
    withToolErrors(async ({ values, percentiles }) => {
      const sorted = [...values].sort((a, b) => a - b);
      const out: Record<string, number> = {};
      for (const p of percentiles) {
        out[`p${p}`] = percentile(sorted, p);
      }
      return jsonOk({ count: values.length, percentiles: out });
    }),
  );

  server.tool(
    "stats_correlation",
    "Pearson correlation coefficient between two equal-length numeric series. Returns r in [-1, 1] plus n and the means / std devs of each series. Use this when you have paired observations (x[i], y[i]) and want to know how linearly they move together.",
    {
      x: z.array(z.number()).min(2),
      y: z.array(z.number()).min(2),
    },
    withToolErrors(async ({ x, y }) => {
      if (x.length !== y.length) {
        throw new Error(
          `x and y must have the same length (got ${x.length} and ${y.length})`,
        );
      }
      return jsonOk(pearson(x, y));
    }),
  );

  server.tool(
    "stats_linear_regression",
    "Ordinary least-squares linear regression of y on x. Returns slope, intercept, r² (coefficient of determination), n, and the residual standard error. Use this for trend lines and simple predictive fits — for anything multivariable, fall back to `calculate` or a real stats environment.",
    {
      x: z.array(z.number()).min(2),
      y: z.array(z.number()).min(2),
    },
    withToolErrors(async ({ x, y }) => {
      if (x.length !== y.length) {
        throw new Error(
          `x and y must have the same length (got ${x.length} and ${y.length})`,
        );
      }
      return jsonOk(linearRegression(x, y));
    }),
  );
}

/* ---------- pure stat helpers ---------- */

function summarize(v: number[]) {
  const n = v.length;
  const sorted = [...v].sort((a, b) => a - b);
  const sum = v.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const variance =
    n > 1
      ? v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)
      : 0;
  return {
    count: n,
    sum,
    mean,
    median: percentile(sorted, 50),
    std: Math.sqrt(variance),
    variance,
    min: sorted[0]!,
    max: sorted[n - 1]!,
  };
}

/** Linear-interpolation percentile (numpy default / Excel PERCENTILE.INC). */
function percentile(sorted: number[], p: number): number {
  const n = sorted.length;
  if (n === 1) return sorted[0]!;
  const rank = (p / 100) * (n - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  const frac = rank - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

function pearson(x: number[], y: number[]) {
  const n = x.length;
  const meanX = x.reduce((a, b) => a + b, 0) / n;
  const meanY = y.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let denomX = 0;
  let denomY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i]! - meanX;
    const dy = y[i]! - meanY;
    num += dx * dy;
    denomX += dx * dx;
    denomY += dy * dy;
  }
  const denom = Math.sqrt(denomX * denomY);
  const r = denom === 0 ? NaN : num / denom;
  return {
    r,
    n,
    meanX,
    meanY,
    stdX: Math.sqrt(denomX / (n - 1)),
    stdY: Math.sqrt(denomY / (n - 1)),
  };
}

function linearRegression(x: number[], y: number[]) {
  const n = x.length;
  const meanX = x.reduce((a, b) => a + b, 0) / n;
  const meanY = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i]! - meanX) * (y[i]! - meanY);
    sxx += (x[i]! - meanX) ** 2;
  }
  const slope = sxx === 0 ? NaN : sxy / sxx;
  const intercept = meanY - slope * meanX;
  // r² = explained variance / total variance
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const yi = x[i]! * slope + intercept;
    ssRes += (y[i]! - yi) ** 2;
    ssTot += (y[i]! - meanY) ** 2;
  }
  const r2 = ssTot === 0 ? NaN : 1 - ssRes / ssTot;
  const residualStdError = n > 2 ? Math.sqrt(ssRes / (n - 2)) : NaN;
  return {
    slope,
    intercept,
    r_squared: r2,
    n,
    residual_std_error: residualStdError,
  };
}
