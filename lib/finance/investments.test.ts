import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { combine, forChat, loadInvestments, parseManual, type Reader } from "./investments.ts";
import { parseYahoo } from "./prices.ts";

const now = new Date("2026-12-30T18:00:00Z");
const fresh = { as_of: "2026-12-30T12:00:00Z" };
const account = (id: string, more = {}) => ({
    kind: "investment", id, connection_id: "c1", status: "open", display_name: `Acct ${id}`,
    masked_account_number: "****1234", sync_status: {}, is_paper: false, raw_type: "TFSA", ...more,
});
const position = (symbol: string, units: unknown, price: unknown, cost: unknown, more = {}) => ({
    instrument: { kind: "stock", id: symbol, symbol, raw_symbol: symbol, description: `${symbol} Inc` },
    units, price, cost_basis: cost, currency: "CAD", ...more,
});
const reader = (over: Record<string, unknown> = {}) =>
    ({
        accounts: async () => [account("a")],
        connections: async () => [{ id: "c1", type: "read", disabled: false, brokerage: { display_name: "Wealthsimple" } }],
        balances: async () => ({ net_value: { amount: "1500.10", currency: "CAD" }, cash: [{ amount: "100.10", currency: "CAD" }], data_freshness: fresh }),
        positions: async () => ({ results: [position("SHOP.TO", "10", "100", "80")], data_freshness: fresh }),
        orders: async () => [],
        transactions: async () => [],
        history: async () => ({ currency: "CAD", history: [] }),
        quote: async () => [],
        ...over,
    }) as unknown as Reader;
const fail = (status?: number) => async () => {
    throw Object.assign(new Error("https://api.snaptrade.com/?clientId=SECRET"), { status });
};
const qtrade = parseManual({ symbol: "td.to", units: "5", cost: "50", currency: "CAD", price: "", priceDate: "2026-12-30" });

test("values, gains and totals keep currencies apart", async () => {
    const d = await loadInvestments(
        reader({
            balances: async () => ({
                net_value: { amount: "3000", currency: "CAD" },
                cash: [{ amount: "10", currency: "CAD" }, { amount: "20.5", currency: "USD" }],
                data_freshness: fresh,
            }),
            positions: async () => ({
                results: [
                    position("SHOP.TO", "10", "100", "80"),
                    position("TD.TO", "0.1", "0.7", "1", {}),
                    position("AAPL", "2", "200", "250", { currency: "USD" }),
                    position("OPT", "1", "2", "1", { currency: "USD", instrument: { kind: "option", symbol: "OPT", multiplier: "100" } }),
                    position("FUT", "1", "5000", "4000", { currency: "USD", instrument: { kind: "future", symbol: "FUT", multiplier: "50" } }),
                    position("NOPRICE", "3", null, "5"),
                ],
            }),
        }),
        null,
        now,
    );
    const h = (s: string) => d.holdings.find((x) => x.symbol === s)!;
    assert.deepEqual([h("SHOP.TO").valueCents, h("SHOP.TO").gainCents], [100000, 20000]);
    assert.deepEqual([h("TD.TO").valueCents, h("TD.TO").gainCents], [7, -3]);
    assert.deepEqual([h("OPT").valueCents, h("OPT").gainCents], [20000, 10000]);
    // Unknown stays unknown, never zero.
    assert.deepEqual([h("FUT").valueCents, h("NOPRICE").valueCents, h("NOPRICE").gainCents], [null, null, null]);
    assert.equal(h("AAPL").share, 40000 / 60000);
    assert.deepEqual(d.totals, [
        { currency: "CAD", valueCents: 300000, cashCents: 1000, gainCents: 19997 },
        { currency: "USD", valueCents: null, cashCents: 2050, gainCents: 0 },
    ]);
    assert.deepEqual(d.problems, []);
});

test("one failure is reported without hiding the rest, and leaks nothing", async () => {
    const d = await loadInvestments(
        reader({
            accounts: async () => [account("a"), account("b"), account("old", { status: "closed" }), account("paper", { is_paper: true })],
            positions: async (id: string) => (id === "b" ? fail(500)() : { results: [position("X", "1", "1", "1")] }),
            orders: fail(429),
            history: fail(403),
        }),
        null,
        now,
    );
    assert.equal(d.accounts.length, 2);
    assert.equal(d.holdings.length, 1);
    assert.equal(d.historyOff, true);
    assert.ok(d.problems.some((p) => p === "Acct b holdings: SnapTrade returned an error (500)."));
    assert.equal(d.problems.filter((p) => /rate limited/.test(p)).length, 2);
    assert.doesNotMatch(JSON.stringify(d), /SECRET|https/);

    const down = await loadInvestments(reader({ accounts: fail(401), connections: fail() }), qtrade, now);
    assert.equal(down.accounts.length, 1); // the typed-in one still shows
    assert.ok(down.problems.some((p) => /Check the key/.test(p)));
});

test("a missing balance falls back to the listed value, or is called out", async () => {
    const listed = await loadInvestments(
        reader({ balances: fail(500), accounts: async () => [account("a", { net_value: { amount: 12.34, currency: "CAD" } })] }), null, now);
    assert.equal(listed.totals[0].valueCents, 1234);
    const none = await loadInvestments(reader({ balances: fail(500) }), null, now);
    assert.equal(none.accounts[0].value, null);
    assert.ok(none.problems.some((p) => /isn't in the totals/.test(p)));
});

test("old data, broken connections and trading access are flagged", async () => {
    const d = await loadInvestments(
        reader({
            connections: async () => [{ id: "c1", type: "trade", disabled: true, brokerage: { display_name: "Wealthsimple" } }],
            balances: async () => ({ net_value: { amount: "1", currency: "CAD" }, cash: [], data_freshness: { as_of: "2026-12-01T00:00:00Z" } }),
        }),
        null,
        now,
    );
    for (const expected of [/disconnected/, /trading allowed/, /2026-12-01/])
        assert.ok(d.problems.some((p) => expected.test(p)), String(expected));
});

test("the typed-in holding uses a live price only in its own currency", async () => {
    const quote = (symbol: string, code: string) => async () => [
        { symbol: { symbol, currency: { code } }, last_trade_price: 60 },
    ];
    const value = async (r: Reader, m = qtrade) => {
        const d = await loadInvestments(r, m, now);
        return [d.accounts.find((a) => a.id === "qtrade")!.value?.cents, d.problems.length];
    };
    assert.deepEqual(await value(reader({ quote: quote("TD.TO", "CAD") })), [30000, 0]);
    assert.deepEqual(await value(reader({ quote: quote("TD", "USD") })), [undefined, 2]);
    // Held elsewhere too: that price is used without asking for a quote.
    const both = reader({ positions: async () => ({ results: [position("TD.TO", "1", "70", "1")] }), quote: fail(500) });
    assert.deepEqual(await value(both), [35000, 0]);
    const typed = { ...qtrade, price: 55, priceDate: "2026-12-01" };
    const d = await loadInvestments(reader({ quote: fail(500) }), typed, now);
    assert.equal(d.holdings.find((h) => h.id === "qtrade")!.priceDate, "2026-12-01");
    assert.ok(d.problems.some((p) => /2026-12-01/.test(p)));
    assert.equal((await loadInvestments(null, typed, now)).totals[0].valueCents, 27500);
});

test("value over time combines accounts without inventing jumps", async () => {
    const rows = (...r: [string, number][]) => r.map(([date, value]) => ({ date, value }));
    const [all, ...none] = combine([
        { id: "a", name: "A", currency: "CAD", rows: rows(["2026-01-01", 100], ["2026-01-02", 110], ["2026-01-03", 120], ["2026-01-04", 130]) },
        { id: "b", name: "B", currency: "CAD", rows: rows(["2026-01-02", 10.1], ["2026-01-04", 20.2]) },
        { id: "c", name: "C", currency: "USD", rows: rows(["2026-01-02", 999]) },
    ]);
    assert.deepEqual(all.rows, rows(["2026-01-02", 120.1], ["2026-01-03", 130.1], ["2026-01-04", 150.2]));
    assert.equal(none.length, 0);

    const r = reader({ history: async () => ({ currency: "CAD", history: [{ date: "2026-12-01", total_value: "1000" }] }) });
    const prices = (currency: string) => async () => ({ currency, rows: [{ date: "2026-12-01", close: 60 }] });
    const names = async (p: Parameters<typeof loadInvestments>[3]) =>
        (await loadInvestments(r, qtrade, now, p)).history.map((h) => [h.name, h.rows[0].value]);
    assert.deepEqual(await names(prices("CAD")), [["All accounts", 1300], ["Acct a", 1000], ["Qtrade", 300]]);
    assert.deepEqual(await names(prices("USD")), [["Acct a", 1000]]);
    assert.deepEqual(await names(fail(500)), [["Acct a", 1000]]);
});

test("past prices: only the right symbol, skipping days without trades", () => {
    const reply = (symbol: string) => ({
        chart: { result: [{ meta: { currency: "CAD", symbol, gmtoffset: -18000 }, timestamp: [1798641000, 1798727400], indicators: { quote: [{ close: [1.4, null] }] } }] },
    });
    assert.deepEqual(parseYahoo(reply("SHOP.TO"), "SHOP.TO"), { currency: "CAD", rows: [{ date: "2026-12-30", close: 1.4 }] });
    assert.equal(parseYahoo(reply("SHOP.L"), "SHOP.TO"), null);
    assert.equal(parseYahoo({ chart: { result: null } }, "SHOP.TO"), null);
    assert.equal(parseYahoo(null, "SHOP.TO"), null);
});

test("typed-in holdings are checked", () => {
    assert.deepEqual(qtrade, { symbol: "TD.TO", units: 5, cost: 50, price: null, currency: "CAD", priceDate: null });
    for (const bad of [{ symbol: "A,B" }, { units: "0" }, { units: "x" }, { cost: "-1" }, { cost: "" }, { currency: "EUR" }, { price: "0" }])
        assert.throws(() => parseManual({ symbol: "TD.TO", units: "5", cost: "5", currency: "CAD", ...bad }), JSON.stringify(bad));
    assert.throws(() => parseManual(null));
});

test("chat gets figures without account numbers or ids", async () => {
    const d = await loadInvestments(
        reader({
            accounts: async () => [account("id-one", { display_name: "TFSA" }), account("id-two", { display_name: "TFSA", masked_account_number: "****9876" }), account("id-3", { display_name: "RRSP 55512345" })],
            transactions: async () => [{ transaction_id: "t", type: "DIVIDEND", date: "2026-12-01T00:00:00Z", description: "ACCT 55512345", instrument: null, priced_in: { kind: "cash", code: "CAD" }, amount: "1.25", units: "0", price: null }],
            positions: fail(500),
        }),
        null,
        now,
    );
    assert.ok(d.accounts.some((a) => a.name === "TFSA (9876)"));
    assert.equal(d.activity[0].amount?.cents, 125);
    const sent = JSON.stringify(forChat(d));
    assert.match(sent, /RRSP/);
    assert.match(sent, /1\.25 CAD/);
    assert.doesNotMatch(sent, /1234|9876|555|id-/);
});

test("nothing can place, change or cancel an order", () => {
    const root = new URL("../../", import.meta.url);
    const calls = new Set<string>();
    for (const dir of ["app", "components", "lib"])
        for (const f of readdirSync(new URL(dir, root), { recursive: true, encoding: "utf8" })) {
            if (!/\.tsx?$/.test(f) || f.endsWith(".test.ts")) continue;
            const code = readFileSync(new URL(`${dir}/${f}`, root), "utf8");
            const usesSdk = /^(?!import type)[^\n]*(from|import\()\s*["']snaptrade/m.test(
                code.replace(/import type \{[^}]*\} from "snaptrade[^\n]*/g, ""),
            );
            assert.equal(usesSdk, f === "finance/snaptrade.ts" && dir === "lib", `${dir}/${f}`);
            if (usesSdk) for (const m of code.matchAll(/(?:info|api\.\w+)\.(\w+)\(/g)) calls.add(m[1]);
        }
    assert.deepEqual([...calls].sort(), [
        "getAccountBalanceHistory", "getAccountBalancesV2", "getAccountTransactions", "getAllAccountOrders",
        "getAllAccountPositions", "getUserAccountQuotes", "listAllUserAccounts", "listBrokerageAuthorizations",
    ]);
});
