// Turns SnapTrade's replies into small view models. No SDK code here, only its types,
// so it runs in tests. Money is integer cents, and currencies are never added together.

import type {
    AccountBalancesV2Response,
    AccountOrder,
    AccountPosition,
    AccountValueHistoryResponse,
    Activity,
    AllAccountPositionsResponse,
    BrokerageAuthorization,
    ConnectionAccount,
    SymbolsQuotesInner,
} from "snaptrade-typescript-sdk";
import { isIsoDate } from "./core.ts";
import type { PriceHistory } from "./prices.ts";

export type Reader = {
    accounts(): Promise<ConnectionAccount[]>;
    connections(): Promise<BrokerageAuthorization[]>;
    balances(accountId: string): Promise<AccountBalancesV2Response>;
    positions(accountId: string): Promise<AllAccountPositionsResponse>;
    orders(accountId: string): Promise<AccountOrder[]>;
    transactions(accountId: string): Promise<Activity[]>;
    history(accountId: string): Promise<AccountValueHistoryResponse>;
    quote(accountId: string, symbol: string): Promise<SymbolsQuotesInner[]>;
};

/** One holding typed in by hand, for a brokerage SnapTrade can't connect. */
export type ManualHolding = {
    symbol: string;
    units: number;
    /** Average price paid per share. */
    cost: number;
    currency: string;
    /** Used only when no live price is found. */
    price: number | null;
    priceDate: string | null;
};

export type Money = { currency: string; cents: number };

export type InvestmentAccount = {
    id: string;
    name: string;
    institution: string;
    suffix: string;
    type: string;
    investment: boolean;
    value: Money | null;
    cash: Money[];
    asOf: string | null;
};

export type Holding = {
    id: string;
    account: string;
    symbol: string;
    name: string;
    currency: string | null;
    units: number | null;
    cost: number | null;
    price: number | null;
    valueCents: number | null;
    gainCents: number | null;
    /** Share of everything held in the same currency, 0 to 1. */
    share: number | null;
    /** Already part of the account's cash. */
    isCash: boolean;
    /** Set when the price was typed by hand. */
    priceDate?: string | null;
};

export type Order = {
    id: string;
    account: string;
    date: string | null;
    action: string;
    symbol: string;
    units: number | null;
    price: number | null;
    currency: string | null;
    status: string;
};

export type ActivityRow = {
    id: string;
    account: string;
    date: string;
    type: string;
    symbol: string;
    units: number | null;
    amount: Money | null;
};

export type Totals = {
    currency: string;
    /** Null when no account is valued in this currency, only things held inside one. */
    valueCents: number | null;
    cashCents: number;
    gainCents: number;
};

export type ValueHistory = {
    /** An account's id, or "all" plus a currency for the combined one. */
    id: string;
    name: string;
    currency: string;
    rows: { date: string; value: number }[];
};

export type Investments = {
    retrievedAt: string;
    accounts: InvestmentAccount[];
    holdings: Holding[];
    orders: Order[];
    activity: ActivityRow[];
    /** Combined ones first. */
    history: ValueHistory[];
    totals: Totals[];
    problems: string[];
    historyOff: boolean;
};

const STALE_DAYS = 4;

/** Null for missing or unreadable numbers: never treat them as zero. */
const num = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};
const toCents = (n: number) => Math.round(n * 100);
const money = (amount: unknown, currency: unknown): Money | null => {
    const n = num(amount);
    return n === null || typeof currency !== "string" || !currency
        ? null
        : { currency, cents: toCents(n) };
};

/** Safe to show: SDK messages carry headers and addresses, so only the cause is kept. */
export function reason(e: unknown): string {
    const { status, code } = (e ?? {}) as { status?: number; code?: string };
    if (status === 401 || status === 403) return "SnapTrade refused access. Check the key.";
    if (status === 429) return "SnapTrade is rate limited. Wait a few minutes.";
    if (code === "ECONNABORTED" || code === "ETIMEDOUT") return "SnapTrade took too long to answer.";
    return status ? `SnapTrade returned an error (${status}).` : "Couldn't reach SnapTrade.";
}

type AnyInstrument = {
    kind?: string;
    symbol?: string;
    code?: string;
    description?: string | null;
    multiplier?: string;
} | null;
const symbolOf = (i: AnyInstrument) => i?.symbol ?? i?.code ?? "";

// What one unit is worth is price × this. Futures and other contracts aren't worth
// their full price, so they get no value instead of a wrong one.
const PER_SHARE = new Set([
    "stock", "preferred_stock", "adr", "etf", "mutual_fund", "cef", "crypto", "tokenized_asset",
]);
function multiplier(i: AnyInstrument): number | null {
    if (i?.kind === "option") return num(i.multiplier);
    return i?.kind && PER_SHARE.has(i.kind) ? 1 : null;
}

function valued(units: number | null, price: number | null, cost: number | null, times: number | null) {
    const valueCents =
        units === null || price === null || times === null ? null : toCents(units * price * times);
    return {
        valueCents,
        gainCents:
            valueCents === null || cost === null
                ? null
                : valueCents - toCents(units! * cost * times!),
    };
}

function toHolding(p: AccountPosition, account: string, index: number): Holding {
    const i = p.instrument as AnyInstrument;
    const [units, price, cost] = [num(p.units), num(p.price), num(p.cost_basis)];
    return {
        id: `${account}-${index}`,
        account,
        symbol: symbolOf(i) || "Unknown",
        name: i?.description ?? "",
        currency: p.currency ?? null,
        units,
        cost,
        price,
        ...valued(units, price, cost, multiplier(i)),
        share: null,
        isCash: p.cash_equivalent === true,
    };
}

export async function loadInvestments(
    reader: Reader | null,
    manual: ManualHolding | null,
    now = new Date(),
    pricesOf: (symbol: string) => Promise<PriceHistory | null> = async () => null,
): Promise<Investments> {
    const problems: string[] = [];
    const out: Investments = {
        retrievedAt: now.toISOString(),
        accounts: [],
        holdings: [],
        orders: [],
        activity: [],
        history: [],
        totals: [],
        problems,
        historyOff: false,
    };
    /** One failed request becomes a visible problem; everything else still loads. */
    const attempt = async <T>(what: string, run: () => Promise<T>): Promise<T | null> => {
        try {
            return await run();
        } catch (e) {
            problems.push(`${what}: ${reason(e)}`);
            return null;
        }
    };

    const pastPrices = manual ? pricesOf(manual.symbol).catch(() => null) : null;
    let quoteFrom: string | null = null;
    if (reader) {
        const [list, connections] = await Promise.all([
            attempt("Accounts", () => reader.accounts()),
            attempt("Connection status", () => reader.connections()),
        ]);
        for (const c of connections ?? []) {
            const name = c.brokerage?.display_name ?? c.brokerage?.name ?? c.name ?? "A brokerage";
            if (c.disabled)
                problems.push(`${name} is disconnected, so its figures are old. Reconnect it in SnapTrade.`);
            if (c.type === "trade")
                problems.push(
                    `${name} is connected with trading allowed. This app can't trade, but reconnecting it as read-only in SnapTrade is safer.`,
                );
        }
        const open = (list ?? []).filter(
            (a) =>
                a.status !== "closed" &&
                a.status !== "archived" &&
                !("is_paper" in a && a.is_paper === true),
        );
        await Promise.all(
            open.map(async (a) => {
                const connection = connections?.find((c) => c.id === a.connection_id);
                const institution =
                    connection?.brokerage?.display_name ?? connection?.brokerage?.name ?? "";
                const suffix = String(a.masked_account_number ?? "").slice(-4);
                const label = a.display_name || a.raw_type || institution || "Account";
                // Two accounts can share a name; the last digits tell them apart.
                const name =
                    open.filter((b) => (b.display_name || b.raw_type) === (a.display_name || a.raw_type)).length > 1
                        ? `${label} (${suffix})`
                        : label;
                const investment = a.kind === "investment";
                const skip = Promise.resolve(null);
                const [balances, positions, orders, activity, history] = await Promise.all([
                    attempt(`${name} balances`, () => reader.balances(a.id)),
                    investment ? attempt(`${name} holdings`, () => reader.positions(a.id)) : skip,
                    investment ? attempt(`${name} orders`, () => reader.orders(a.id)) : skip,
                    attempt(`${name} activity`, () => reader.transactions(a.id)),
                    // A free add-on that's off by default, so failing isn't a problem to report.
                    investment
                        ? reader.history(a.id).catch(() => ((out.historyOff = true), null))
                        : skip,
                ]);
                const listed = (a as { net_value?: { amount?: number | null; currency?: string | null } | null })
                    .net_value;
                const asOf = balances?.data_freshness?.as_of ?? null;
                if (asOf && now.getTime() - Date.parse(asOf) > STALE_DAYS * 86400_000)
                    problems.push(`${name}: figures are from ${asOf.slice(0, 10)}.`);
                const sync = (a.sync_status as { transactions?: { initial_sync_completed?: boolean } })
                    ?.transactions;
                if (sync?.initial_sync_completed === false)
                    problems.push(`${name}: SnapTrade is still loading its past activity.`);
                if (investment) quoteFrom ??= a.id;
                out.accounts.push({
                    id: a.id,
                    name,
                    institution,
                    suffix,
                    type: a.raw_type ?? a.kind.replaceAll("_", " "),
                    investment,
                    value:
                        money(balances?.net_value?.amount, balances?.net_value?.currency) ??
                        money(listed?.amount, listed?.currency),
                    cash: (balances?.cash ?? []).flatMap((c) => money(c.amount, c.currency) ?? []),
                    asOf,
                });
                out.holdings.push(...(positions?.results ?? []).map((p, i) => toHolding(p, name, i)));
                for (const o of orders ?? [])
                    out.orders.push({
                        id: `${a.id}-${o.brokerage_order_id}`,
                        account: name,
                        date: o.time_executed ?? o.time_placed ?? o.time_updated ?? null,
                        action: o.legs.map((l) => l.action).join(" / "),
                        symbol: o.legs.map((l) => symbolOf(l.instrument as AnyInstrument)).join(" / "),
                        units: num(o.status === "EXECUTED" ? (o.filled_quantity ?? o.total_quantity) : o.total_quantity),
                        price: num(o.execution_price),
                        currency: symbolOf((o.priced_in ?? null) as AnyInstrument) || null,
                        status: o.status,
                    });
                (activity ?? []).forEach((t, i) =>
                    out.activity.push({
                        id: `${a.id}-${t.transaction_id ?? i}`,
                        account: name,
                        date: String(t.date).slice(0, 10),
                        type: t.type,
                        symbol: symbolOf(t.instrument as AnyInstrument),
                        units: num(t.units) || null,
                        amount: money(t.amount, symbolOf(t.priced_in as AnyInstrument)),
                    }),
                );
                const rows = (history?.history ?? [])
                    .flatMap((h) => {
                        const value = num(h.total_value);
                        return h.date && value !== null ? [{ date: h.date.slice(0, 10), value }] : [];
                    })
                    .sort((x, y) => x.date.localeCompare(y.date));
                if (rows.length && history?.currency)
                    out.history.push({ id: a.id, name, currency: history.currency, rows });
            }),
        );
    }

    if (manual) {
        await addManual(out, manual, reader, quoteFrom);
        const past = await pastPrices;
        // Assumes the same number of shares all year.
        if (past?.currency === manual.currency)
            out.history.push({
                id: "qtrade",
                name: "Qtrade",
                currency: past.currency,
                rows: past.rows.map((r) => ({ date: r.date, value: toCents(r.close * manual.units) / 100 })),
            });
    }
    out.history.sort((a, b) => a.name.localeCompare(b.name));
    out.history.unshift(...combine(out.history));

    const sums = new Map<string, Totals>();
    const sum = (currency: string) => {
        if (!sums.has(currency))
            sums.set(currency, { currency, valueCents: null, cashCents: 0, gainCents: 0 });
        return sums.get(currency)!;
    };
    for (const a of out.accounts.filter((a) => a.investment)) {
        if (a.value) {
            const total = sum(a.value.currency);
            total.valueCents = (total.valueCents ?? 0) + a.value.cents;
        } else problems.push(`${a.name}: no total value available, so it isn't in the totals.`);
        for (const c of a.cash) sum(c.currency).cashCents += c.cents;
    }
    const held = new Map<string, number>();
    for (const h of out.holdings) {
        if (!h.currency) continue;
        if (h.gainCents !== null) sum(h.currency).gainCents += h.gainCents;
        held.set(h.currency, (held.get(h.currency) ?? 0) + Math.max(0, h.valueCents ?? 0));
    }
    for (const h of out.holdings) {
        const whole = h.currency ? held.get(h.currency) : 0;
        if (whole && h.valueCents !== null && h.valueCents >= 0) h.share = h.valueCents / whole;
    }
    out.totals = [...sums.values()].sort((a, b) => a.currency.localeCompare(b.currency));
    out.accounts.sort((a, b) => a.name.localeCompare(b.name));
    out.holdings.sort((a, b) => (b.valueCents ?? 0) - (a.valueCents ?? 0));
    out.orders.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
    out.activity.sort((a, b) => b.date.localeCompare(a.date));
    return out;
}

/** One line per currency held in two or more accounts. */
export function combine(series: ValueHistory[]): ValueHistory[] {
    return [...new Set(series.map((s) => s.currency))].flatMap((currency) => {
        const parts = series.filter((s) => s.currency === currency && s.rows.length);
        if (parts.length < 2) return [];
        // Starts once every account has a figure, so one appearing late isn't mistaken for a gain.
        // ponytail: opening a new account shortens this line; use its opening date if that matters.
        const start = parts.map((p) => p.rows[0].date).sort().at(-1)!;
        const maps = parts.map((p) => new Map(p.rows.map((r) => [r.date, r.value])));
        const last = parts.map((p) => p.rows.filter((r) => r.date <= start).at(-1)!.value);
        const dates = [...new Set(parts.flatMap((p) => p.rows.map((r) => r.date)))].sort();
        return [
            {
                id: `all-${currency}`,
                name: "All accounts",
                currency,
                rows: dates
                    .filter((d) => d >= start)
                    .map((date) => {
                        // Weekends and holidays keep the previous figure.
                        maps.forEach((m, i) => (last[i] = m.get(date) ?? last[i]));
                        return { date, value: toCents(last.reduce((a, b) => a + b, 0)) / 100 };
                    }),
            },
        ];
    });
}

/** Price: the same share held elsewhere, then a quote, then the one typed by hand. */
async function addManual(
    out: Investments,
    m: ManualHolding,
    reader: Reader | null,
    quoteFrom: string | null,
) {
    let price =
        out.holdings.find((h) => h.symbol === m.symbol && h.currency === m.currency && h.price !== null)
            ?.price ?? null;
    if (price === null && reader && quoteFrom)
        try {
            const quote = (await reader.quote(quoteFrom, m.symbol)).find(
                // A share listed in two countries has two prices: take only the exact one.
                (q) => q.symbol?.symbol === m.symbol && q.symbol?.currency?.code === m.currency,
            );
            price = num(quote?.last_trade_price) || null;
        } catch {
            // The typed price below covers this, and the page shows its date.
        }
    const live = price !== null;
    price ??= m.price;
    const value = valued(m.units, price, m.cost, 1);
    if (!live)
        out.problems.push(
            price === null
                ? `Qtrade: no price found for ${m.symbol}. Type one in to include it.`
                : `Qtrade: no live price for ${m.symbol}, so it uses the one you typed${m.priceDate ? ` on ${m.priceDate}` : ""}.`,
        );
    out.accounts.push({
        id: "qtrade",
        name: "Qtrade",
        institution: "Typed in by hand",
        suffix: "",
        type: "",
        investment: true,
        value: value.valueCents === null ? null : { currency: m.currency, cents: value.valueCents },
        cash: [],
        asOf: null,
    });
    out.holdings.push({
        id: "qtrade",
        account: "Qtrade",
        symbol: m.symbol,
        name: "",
        currency: m.currency,
        units: m.units,
        cost: m.cost,
        price,
        ...value,
        share: null,
        isCash: false,
        ...(!live && price !== null && { priceDate: m.priceDate }),
    });
}

/** Checks a typed-in holding. Used when saving and when reading it back. */
export function parseManual(input: unknown): ManualHolding {
    const m = (input ?? {}) as Record<string, unknown>;
    const symbol = String(m.symbol ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/.test(symbol))
        throw new Error("Enter a ticker, such as SHOP.TO for Toronto or AAPL for the US");
    const [units, cost, price] = [num(m.units), num(m.cost), num(m.price)];
    if (units === null || units <= 0 || units > 1e9) throw new Error("Enter how many shares you hold");
    if (cost === null || cost < 0 || cost > 1e7)
        throw new Error("Enter the average price you paid per share");
    if (price !== null && (price <= 0 || price > 1e7)) throw new Error("Enter a price above zero");
    if (m.currency !== "CAD" && m.currency !== "USD") throw new Error("Choose CAD or USD");
    return {
        symbol,
        units,
        cost,
        price,
        currency: m.currency,
        priceDate: price !== null && isIsoDate(m.priceDate) ? m.priceDate : null,
    };
}

/** What the AI sees: no account numbers or ids, and no brokerage descriptions. */
export function forChat(data: Investments) {
    const clean = (s: string) => s.replace(/\s*\(?\d{4,}\)?/g, "").replace(/\s*\([^)]{4}\)$/, "");
    const cash = (cents: number | null) => (cents === null ? "unknown" : (cents / 100).toFixed(2));
    return {
        retrieved_at: data.retrievedAt,
        note: "Never add different currencies together. gain is unrealized: value minus average cost, without exchange-rate effects. total value includes cash.",
        totals: data.totals.map((t) => ({
            currency: t.currency,
            value: t.valueCents === null ? "included in the other currency" : cash(t.valueCents),
            cash: cash(t.cashCents),
            gain: cash(t.gainCents),
        })),
        accounts: data.accounts.map((a) => ({
            name: clean(a.name),
            type: a.type,
            value: a.value ? `${cash(a.value.cents)} ${a.value.currency}` : "unknown",
        })),
        holdings: data.holdings.slice(0, 100).map((h) => ({
            account: clean(h.account),
            symbol: h.symbol,
            name: h.name,
            currency: h.currency,
            shares: h.units,
            average_cost: h.cost,
            price: h.price,
            value: cash(h.valueCents),
            gain: cash(h.gainCents),
            share_of_currency: h.share === null ? null : `${(h.share * 100).toFixed(1)}%`,
        })),
        recent_activity: data.activity.slice(0, 50).map((a) => ({
            date: a.date,
            type: a.type,
            symbol: a.symbol,
            shares: a.units,
            amount: a.amount ? `${cash(a.amount.cents)} ${a.amount.currency}` : "unknown",
        })),
        problems: data.problems.map(clean),
    };
}
