import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export interface YieldPoint {
  years: number;
  yield: number; // Percentage, e.g. 4.25
}

export interface CurveResult {
  curve: YieldPoint[];
  source: "ft_yield_curve" | "ft_yield_curve_cached" | "ft_yield_curve_stale";
}

const FT_BONDS_URL = "https://markets.ft.com/data/bonds";
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

const MATURITIES = [
  { label: "1 Month", years: 1 / 12 },
  { label: "3 Month", years: 3 / 12 },
  { label: "6 Month", years: 6 / 12 },
  { label: "1 Year", years: 1 },
  { label: "2 Year", years: 2 },
  { label: "3 Year", years: 3 },
  { label: "4 Year", years: 4 },
  { label: "5 Year", years: 5 },
  { label: "7 Year", years: 7 },
  { label: "8 Year", years: 8 },
  { label: "9 Year", years: 9 },
  { label: "10 Year", years: 10 },
  { label: "15 Year", years: 15 },
  { label: "20 Year", years: 20 },
  { label: "30 Year", years: 30 },
];

export async function getUkYieldCurve(
  supabase: SupabaseClient,
  forceRefresh = false
): Promise<CurveResult> {
  const { data: cached } = await supabase
    .from("yield_curve_cache")
    .select("curve, fetched_at")
    .eq("id", "UK_GILT_FT")
    .maybeSingle();

  const cacheAgeMs = cached?.fetched_at
    ? Date.now() - new Date(cached.fetched_at).getTime()
    : Infinity;

  if (!forceRefresh && cached?.curve?.length && cacheAgeMs < CACHE_TTL_MS) {
    return { curve: cached.curve as YieldPoint[], source: "ft_yield_curve_cached" };
  }

  try {
    const res = await fetch(FT_BONDS_URL, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
    });

    const html = await res.text();
    if (!res.ok || html.toLowerCase().includes("cloudflare")) {
      throw new Error(`FT blocked or HTTP ${res.status}`);
    }

    const ukIdx = html.indexOf("United Kingdom yield curve");
    const searchArea = ukIdx > -1 ? html.substring(ukIdx, ukIdx + 10000) : html;

    const curve: YieldPoint[] = [];
    for (const mat of MATURITIES) {
      const regex = new RegExp(
        `${mat.label}[\\s\\S]{0,100}?<\\/td>\\s*<td[^>]*>\\s*(-?[0-9.]+)`,
        "i"
      );
      const match = searchArea.match(regex);
      if (match?.[1]) {
        curve.push({ years: mat.years, yield: parseFloat(match[1]) });
      }
    }

    if (curve.length === 0) {
      throw new Error("FT yield curve parse returned 0 points");
    }

    curve.sort((a, b) => a.years - b.years);

    await supabase.from("yield_curve_cache").upsert({
      id: "UK_GILT_FT",
      curve,
      fetched_at: new Date().toISOString(),
    });

    return { curve, source: "ft_yield_curve" };
  } catch (err) {
    console.warn("FT yield curve fetch failed, using cached fallback:", err);
    if (cached?.curve?.length) {
      return { curve: cached.curve as YieldPoint[], source: "ft_yield_curve_stale" };
    }
    throw err;
  }
}

function interpolateYield(yearsToMaturity: number, curve: YieldPoint[]): number {
  if (yearsToMaturity <= curve[0].years) return curve[0].yield;
  const last = curve[curve.length - 1];
  if (yearsToMaturity >= last.years) return last.yield;

  for (let i = 0; i < curve.length - 1; i++) {
    const low = curve[i];
    const high = curve[i + 1];
    if (yearsToMaturity >= low.years && yearsToMaturity <= high.years) {
      const t = (yearsToMaturity - low.years) / (high.years - low.years);
      return low.yield + t * (high.yield - low.yield);
    }
  }
  return last.yield;
}

export function estimateGiltPrice(
  maturityDate: string | Date,
  coupon: number,
  curve: YieldPoint[],
  asOfDate: Date = new Date()
): number {
  const target = new Date(maturityDate);
  const yearsToMaturity =
    (target.getTime() - asOfDate.getTime()) / (1000 * 60 * 60 * 24 * 365.25);

  if (yearsToMaturity <= 0) return 1.0;

  const annualCoupon = coupon < 0.2 ? coupon * 100 : coupon;
  const matchedYield = interpolateYield(yearsToMaturity, curve);

  const y = matchedYield / 100 / 2;
  const c = annualCoupon / 2;
  const n = yearsToMaturity * 2;

  const estimatedPrice =
    y === 0
      ? c * n + 100
      : c * ((1 - Math.pow(1 + y, -n)) / y) + 100 * Math.pow(1 + y, -n);

  return Math.round((estimatedPrice / 100) * 10000) / 10000;
}
