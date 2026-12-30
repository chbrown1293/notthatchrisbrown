/** Daily closing prices, oldest first. */
export type PriceHistory = { currency: string; rows: { date: string; close: number }[] };

/** Reads Yahoo's chart reply. Null when it's for another symbol or has no prices. */
export function parseYahoo(reply: unknown, symbol: string): PriceHistory | null {
    const r = (reply as { chart?: { result?: YahooResult[] | null } } | null)?.chart?.result?.[0];
    if (!r?.meta?.currency || r.meta.symbol !== symbol) return null;
    const closes = r.indicators?.quote?.[0]?.close ?? [];
    const rows = (r.timestamp ?? []).flatMap((t, i) => {
        const close = closes[i];
        // Exchange-local day; days without trades have no price.
        return typeof close === "number" && close > 0
            ? [{ date: new Date((t + (r.meta!.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10), close }]
            : [];
    });
    return rows.length ? { currency: r.meta.currency, rows } : null;
}

type YahooResult = {
    meta?: { currency?: string; symbol?: string; gmtoffset?: number };
    timestamp?: number[];
    indicators?: { quote?: { close?: (number | null)[] }[] };
};

/** Free but unofficial, so callers must cope without it. Only the ticker is sent. */
export async function yearOfPrices(symbol: string): Promise<PriceHistory | null> {
    const res = await fetch(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d`,
        { cache: "no-store", signal: AbortSignal.timeout(10_000) },
    );
    return res.ok ? parseYahoo(await res.json(), symbol) : null;
}
