import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { estimateGiltPrice, getUkYieldCurve } from "./giltPricer.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MANUAL_COOLDOWN_MS = 60 * 1000; // 60 seconds
const DAILY_NAV_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

interface InstrumentRow {
  id: string;
  ticker: string;
  isin: string | null;
  pricing_cadence: "INTRADAY_15M" | "DAILY_NAV" | "GILT_FEED" | "MANUAL";
  price_scale: number;
  maturity_date: string | null;
  coupon_rate: number | null;
}

interface QuoteResult {
  priceGbp: number;
  dailyChangePct: number;
  source: string;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function mapTickerForYahoo(ticker: string): string {
  const trimmed = ticker.trim();
  if (/^LON:/i.test(trimmed)) {
    return `${trimmed.slice(4).toUpperCase()}.L`;
  }
  return trimmed;
}

async function fetchYahooQuote(symbol: string, priceScale: number): Promise<QuoteResult> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; FamilyPortfolioSync/1.0)",
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`Yahoo HTTP ${res.status} for ${symbol}`);
  }
  const data = await res.json();
  const meta = data?.chart?.result?.[0]?.meta;
  const rawPrice = Number(meta?.regularMarketPrice);
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
    throw new Error(`Invalid Yahoo price for ${symbol}`);
  }

  const prevClose = Number(meta?.chartPreviousClose ?? meta?.previousClose);
  const dailyChangePct =
    Number.isFinite(prevClose) && prevClose > 0
      ? ((rawPrice - prevClose) / prevClose) * 100
      : 0;

  const scale = Number.isFinite(priceScale) && priceScale > 0 ? priceScale : 1;
  return {
    priceGbp: Number((rawPrice * scale).toFixed(6)),
    dailyChangePct: Number(dailyChangePct.toFixed(6)),
    source: "yahoo_v8",
  };
}

async function fetchCustomQuote(
  baseUrl: string,
  apiKey: string | undefined,
  symbol: string,
  priceScale: number,
  sourceLabel: string
): Promise<QuoteResult> {
  const url = baseUrl.includes("{ticker}")
    ? baseUrl.replace("{ticker}", encodeURIComponent(symbol))
    : `${baseUrl.replace(/\/$/, "")}/${encodeURIComponent(symbol)}`;

  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`${sourceLabel} HTTP ${res.status} for ${symbol}`);
  }
  const data = await res.json();
  const rawPrice = Number(data?.price ?? data?.nav ?? data?.regularMarketPrice);
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
    throw new Error(`Invalid ${sourceLabel} price for ${symbol}`);
  }
  const dailyChangePct = Number(data?.daily_change_pct ?? data?.changePct ?? 0);
  const scale = Number.isFinite(priceScale) && priceScale > 0 ? priceScale : 1;
  return {
    priceGbp: Number((rawPrice * scale).toFixed(6)),
    dailyChangePct: Number.isFinite(dailyChangePct) ? Number(dailyChangePct.toFixed(6)) : 0,
    source: sourceLabel,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
  let secretKeyValues: string[] = [];
  if (secretKeysRaw) {
    try {
      const parsed = JSON.parse(secretKeysRaw);
      if (parsed && typeof parsed === "object") {
        secretKeyValues = Object.values(parsed).filter((v): v is string => typeof v === "string" && v.length > 0);
      }
    } catch {
      // Ignore malformed JSON
    }
  }
  const privilegedKey = secretKeyValues[0] || serviceRoleKey;
  if (!supabaseUrl || !privilegedKey) {
    return jsonResponse({ error: "Missing Supabase environment configuration" }, 500);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const apiKeyHeader = (req.headers.get("apikey") ?? "").trim();
  if (!token && !apiKeyHeader) {
    return jsonResponse({ error: "Missing Authorization header" }, 401);
  }

  const adminClient = createClient(supabaseUrl, privilegedKey, {
    auth: { persistSession: false },
  });

  const validPrivilegedKeys = new Set<string>([
    ...secretKeyValues,
    ...(serviceRoleKey ? [serviceRoleKey] : []),
  ]);
  const isServiceRole =
    (token.length > 0 && validPrivilegedKeys.has(token)) ||
    (apiKeyHeader.length > 0 && validPrivilegedKeys.has(apiKeyHeader));
  if (!isServiceRole) {
    const clientKey = anonKey || apiKeyHeader;
    if (!clientKey || !token) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    const userClient = createClient(supabaseUrl, clientKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false },
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) {
      return jsonResponse({ error: "Invalid user JWT" }, 401);
    }
    const { data: profile, error: profErr } = await adminClient
      .from("user_profiles")
      .select("role")
      .eq("user_id", userData.user.id)
      .maybeSingle();

    if (profErr || !profile || !["admin", "household_viewer"].includes(profile.role)) {
      return jsonResponse({ error: "Forbidden: insufficient role" }, 403);
    }

    // 60-second cooldown on manual refresh
    const { data: latestPrice } = await adminClient
      .from("instrument_prices")
      .select("fetched_at")
      .order("fetched_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latestPrice?.fetched_at) {
      const ageMs = Date.now() - new Date(latestPrice.fetched_at).getTime();
      if (ageMs < MANUAL_COOLDOWN_MS) {
        const retryAfterSec = Math.ceil((MANUAL_COOLDOWN_MS - ageMs) / 1000);
        return jsonResponse(
          {
            error: `Manual refresh cooldown active. Try again in ${retryAfterSec}s.`,
            retry_after_seconds: retryAfterSec,
          },
          429
        );
      }
    }
  }

  let body: { force?: boolean } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const force = Boolean(body?.force);

  const { data: instruments, error: instErr } = await adminClient
    .from("instruments")
    .select("id, ticker, isin, pricing_cadence, price_scale, maturity_date, coupon_rate");

  if (instErr || !instruments) {
    return jsonResponse({ error: instErr?.message ?? "Failed to load instruments" }, 500);
  }

  // Load latest fetched_at per instrument for DAILY_NAV TTL check
  const latestMap = new Map<string, number>();
  const { data: recentPrices } = await adminClient
    .from("instrument_prices")
    .select("instrument_id, fetched_at")
    .order("fetched_at", { ascending: false })
    .limit(500);

  for (const row of recentPrices ?? []) {
    if (!latestMap.has(row.instrument_id)) {
      latestMap.set(row.instrument_id, new Date(row.fetched_at).getTime());
    }
  }

  const marketDataUrl = Deno.env.get("MARKET_DATA_API_URL");
  const marketDataKey = Deno.env.get("MARKET_DATA_API_KEY");
  const fundNavUrl = Deno.env.get("FUND_NAV_API_URL");
  const fundNavKey = Deno.env.get("FUND_NAV_API_KEY");

  const nowIso = new Date().toISOString();
  const inserts: Array<{
    instrument_id: string;
    price_gbp: number;
    daily_change_pct: number;
    source: string;
    fetched_at: string;
  }> = [];
  const errors: Array<{ ticker: string; message: string }> = [];
  let skippedCount = 0;

  const giltInstruments: InstrumentRow[] = [];

  for (const inst of instruments as InstrumentRow[]) {
    if (inst.pricing_cadence === "MANUAL") {
      skippedCount++;
      continue;
    }

    if (inst.pricing_cadence === "GILT_FEED") {
      giltInstruments.push(inst);
      continue;
    }

    if (inst.pricing_cadence === "DAILY_NAV") {
      const lastTs = latestMap.get(inst.id);
      if (!force && lastTs && Date.now() - lastTs < DAILY_NAV_TTL_MS) {
        skippedCount++;
        continue;
      }
      try {
        const symbol = inst.isin || inst.ticker;
        const quote = fundNavUrl
          ? await fetchCustomQuote(fundNavUrl, fundNavKey, symbol, Number(inst.price_scale), "fund_nav_api")
          : await fetchYahooQuote(mapTickerForYahoo(symbol), Number(inst.price_scale));

        if (!Number.isFinite(quote.priceGbp) || quote.priceGbp <= 0) {
          throw new Error("Computed NAV is not finite");
        }
        inserts.push({
          instrument_id: inst.id,
          price_gbp: quote.priceGbp,
          daily_change_pct: quote.dailyChangePct,
          source: quote.source,
          fetched_at: nowIso,
        });
      } catch (err) {
        errors.push({
          ticker: inst.ticker,
          message: `DAILY_NAV skipped (existing/manual price preserved): ${(err as Error).message}`,
        });
      }
      continue;
    }

    if (inst.pricing_cadence === "INTRADAY_15M") {
      try {
        const yahooSymbol = mapTickerForYahoo(inst.ticker);
        const quote = marketDataUrl
          ? await fetchCustomQuote(marketDataUrl, marketDataKey, yahooSymbol, Number(inst.price_scale), "market_data_api")
          : await fetchYahooQuote(yahooSymbol, Number(inst.price_scale));

        if (!Number.isFinite(quote.priceGbp) || quote.priceGbp <= 0) {
          throw new Error("Computed quote is not finite");
        }
        inserts.push({
          instrument_id: inst.id,
          price_gbp: quote.priceGbp,
          daily_change_pct: quote.dailyChangePct,
          source: quote.source,
          fetched_at: nowIso,
        });
      } catch (err) {
        errors.push({
          ticker: inst.ticker,
          message: (err as Error).message,
        });
      }
    }
  }

  // Batch GILT_FEED pricing once per invocation
  if (giltInstruments.length > 0) {
    try {
      const curveResult = await getUkYieldCurve(adminClient, force);
      for (const inst of giltInstruments) {
        try {
          if (!inst.maturity_date || inst.coupon_rate === null || inst.coupon_rate === undefined) {
            throw new Error("Missing maturity_date or coupon_rate");
          }
          const priceGbp = estimateGiltPrice(
            inst.maturity_date,
            Number(inst.coupon_rate),
            curveResult.curve
          );
          if (!Number.isFinite(priceGbp) || priceGbp <= 0) {
            throw new Error("Estimated gilt price is not finite");
          }
          inserts.push({
            instrument_id: inst.id,
            price_gbp: priceGbp,
            daily_change_pct: 0,
            source: curveResult.source,
            fetched_at: nowIso,
          });
        } catch (err) {
          errors.push({ ticker: inst.ticker, message: (err as Error).message });
        }
      }
    } catch (err) {
      errors.push({
        ticker: "GILT_BATCH",
        message: `UK yield curve unavailable: ${(err as Error).message}`,
      });
    }
  }

  if (inserts.length > 0) {
    const { error: insertErr } = await adminClient.from("instrument_prices").insert(inserts);
    if (insertErr) {
      return jsonResponse(
        {
          updated_count: 0,
          skipped_count: skippedCount,
          errors: [...errors, { ticker: "DB_INSERT", message: insertErr.message }],
          timestamp: nowIso,
        },
        500
      );
    }
  }

  return jsonResponse({
    updated_count: inserts.length,
    skipped_count: skippedCount,
    errors,
    timestamp: nowIso,
  });
});
