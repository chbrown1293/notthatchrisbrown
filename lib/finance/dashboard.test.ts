// Run with: npm test
import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileChart } from "./chart.ts";
import { draftDashboard, getDashboardTool } from "./chat.ts";
import { INCOME, TRANSFER, type Transaction } from "./core.ts";
import {
    calculate,
    columnsOf,
    resolvePeriod,
    runBlock,
    runData,
    type Context,
} from "./dashboard.ts";
import { HTML_HELP, type Block, type SummaryData } from "./dashboardSchema.ts";
import { pageDocument } from "./pageFrame.ts";
import { getDashboards, renameTag, setDashboards, withDashboard } from "./db.ts";

const account = (id: string, kind: "bank" | "credit", hidden = false, currency = "CAD") => ({
    id, name: id, institution: "", kind, currency, hidden,
    balanceCents: 12345, balanceDate: "2026-12-29", source: "csv" as const, csvMapping: null,
});
let nextId = 1;
const t = (accountId: string, date: string, dollars: number, category: string, description = category): Transaction => ({
    id: nextId++, accountId, date, amountCents: Math.round(dollars * 100), category, description,
});
const context = (...extra: Transaction[]): Context => ({
    accounts: [
        account("Chequing", "bank"), account("Visa", "credit"),
        account("Secret", "bank", true), account("Dollars", "bank", false, "USD"),
    ],
    transactions: [
        t("Chequing", "2026-10-05", 1000, INCOME),
        t("Visa", "2026-10-10", -100, "Groceries"),
        t("Chequing", "2026-12-01", 2000, INCOME),
        t("Visa", "2026-12-02", -60, "Groceries"),
        t("Visa", "2026-12-03", -30, "Eating out"),
        t("Visa", "2026-12-04", -10, "Travel"),
        t("Visa", "2026-12-05", 5, "Groceries"),
        t("Chequing", "2026-12-06", -500, TRANSFER),
        t("Visa", "2026-12-06", 500, TRANSFER),
        t("Secret", "2026-12-07", -9999, "Travel"),
        t("Dollars", "2026-12-07", -7777, "Travel"),
        ...extra,
    ].sort((a, b) => b.date.localeCompare(a.date)),
    tags: ["Eating out", "Groceries", "Travel", INCOME, TRANSFER],
    currency: "CAD",
    today: "2026-12-30",
});
const summary = (d: Omit<SummaryData, "source">, ctx = context()) =>
    runData({ source: "summary", ...d }, ctx);
const last3 = { last: 3, unit: "month" } as const;
const spending = { name: "spending", measure: "spending" } as const;

test("moving periods and the matching earlier one", () => {
    const on = (today: string) => ({ ...context(), today });
    const p = (today: string, period: object, previous = false) => {
        const r = resolvePeriod(period as never, on(today), previous);
        return `${r.from} ${r.to}`;
    };
    const month = { last: 1, unit: "month" };
    assert.equal(p("2026-12-30", month), "2026-12-01 2026-12-30");
    assert.equal(p("2026-12-30", month, true), "2026-11-01 2026-11-30");
    assert.equal(p("2027-03-31", month, true), "2027-02-01 2027-02-28");
    assert.equal(p("2027-01-02", { ...month, last: 2, complete: true }), "2026-11-01 2026-12-31");
    assert.equal(p("2027-01-02", { ...month, last: 2, complete: true }, true), "2026-09-01 2026-10-31");
    assert.equal(p("2026-12-30", { last: 1, unit: "week" }), "2026-12-28 2026-12-30");
    assert.equal(p("2026-12-30", { last: 7, unit: "day" }, true), "2026-12-17 2026-12-23");
    assert.equal(p("2026-12-30", { last: 1, unit: "year" }), "2026-01-01 2026-12-30");
    assert.equal(p("2026-12-30", { from: "2026-12-11", to: "2026-12-20" }, true), "2026-12-01 2026-12-10");
    assert.throws(() => p("2026-12-30", "all" as never, true), /previous/);
});

test("sums follow the main page's rules and pick up new transactions", () => {
    const month = { period: { last: 1, unit: "month" }, values: [spending, { name: "income", measure: "income" }] } as const;
    const d = month as unknown as Omit<SummaryData, "source">;
    // Refund netted; transfers, hidden and US dollar accounts left out.
    assert.deepEqual(summary(d), [{ spending: 95, income: 2000 }]);
    assert.equal(summary(d, context(t("Visa", "2026-12-30", -5, "Travel")))[0].spending, 100);
    const flows = summary({
        period: { last: 1, unit: "month" },
        values: [
            { name: "paid", measure: "money_in", filters: { accounts: ["visa"], tags: [TRANSFER] } },
            { name: "all_in", measure: "money_in", filters: { accounts: ["visa"] } },
            { name: "cash", measure: "kept_in_cash" },
            { name: "debt", measure: "debt_paid_down" },
            { name: "cards", measure: "cards_paid_down" },
        ],
    });
    assert.deepEqual(flows, [{ paid: 500, all_in: 505, cash: 1500, debt: 0, cards: 405 }]);
});

test("grouping: empty months are zero, small tags fold into Other, running totals and shares", () => {
    const rows = summary({
        period: last3, group_by: ["month", "tag"],
        values: [{ ...spending, filters: { not_tags: [INCOME] } }],
        top: { count: 1, other: true },
    });
    assert.deepEqual(
        rows.map((r) => [String(r.month).slice(0, 7), r.tag, r.spending]),
        [
            ["2026-10", "Groceries", 100], ["2026-10", "Other", 0],
            ["2026-11", "Groceries", 0], ["2026-11", "Other", 0],
            ["2026-12", "Groceries", 55], ["2026-12", "Other", 40],
        ],
    );
    assert.deepEqual(
        summary({ period: last3, group_by: ["month"], values: [{ ...spending, running: true }] }).map((r) => r.spending),
        [100, 100, 195],
    );
    const shares = summary({
        period: { last: 1, unit: "month" }, group_by: ["tag"],
        values: [{ ...spending, filters: { not_tags: [INCOME] } }],
        formulas: [{ name: "share", formula: "spending / total_spending" }],
    });
    assert.equal(shares[0].tag, "Groceries");
    assert.ok(Math.abs(Number(shares[0].share) - 55 / 95) < 1e-9);
});

test("mistakes are errors, not wrong numbers", () => {
    const bad = (d: object, message: RegExp) =>
        assert.throws(() => summary({ period: last3, values: [spending], ...d } as never), message);
    bad({ values: [{ ...spending, filters: { tags: ["Deleted"] } }] }, /no tag called "Deleted"/);
    bad({ values: [{ ...spending, filters: { accounts: ["zzz"] } }] }, /no account/);
    bad({ group_by: ["month", "week"] }, /only one/);
    bad({ values: [spending, spending] }, /own name/);
    bad({ values: [{ ...spending, running: true }] }, /running/);
    bad({ values: [{ name: "cash", measure: "kept_in_cash", filters: { tags: ["Travel"] } }] }, /no filters/);
    assert.throws(
        () => runBlock({ type: "text", text: "{{nope}}", data: { source: "summary", period: "all", values: [spending] } }, context()),
        /nope/,
    );
});

test("formulas are arithmetic only", () => {
    const names = { rent: 1500, income: 6000, none: null };
    assert.equal(calculate("rent / income * 100", names), 25);
    assert.equal(calculate("-(rent - 500) + 2 * 3.5", names), -993);
    assert.equal(calculate("rent / 0", names), null);
    assert.equal(calculate("rent + none", names), null);
    for (const f of ["constructor", "rent income", "alert(1)", "rent +", "(rent", "rent; income", "__proto__"])
        assert.throws(() => calculate(f, names), /Can't read|Missing/, f);
});

test("live text", () => {
    const { text } = runBlock(
        {
            type: "text", text: "Spent {{spending}}, {{share|percent}} of income, {{n}} times.",
            data: {
                source: "summary", period: { last: 1, unit: "month" },
                values: [spending, { name: "income", measure: "income" }, { name: "n", measure: "count" }],
                formulas: [{ name: "share", formula: "spending / income" }],
            },
        },
        context(),
    ) as { text: string };
    assert.equal(text, "Spent $95.00, 4.8% of income, 5 times.");
});

const chartRows = () =>
    summary({ period: last3, group_by: ["month", "tag"], values: [spending, { name: "n", measure: "count" }] });
const columns = ["month", "tag", "spending", "n"];
const x = { field: "month", type: "temporal", timeUnit: "yearmonth" };
const y = { field: "spending", type: "quantitative" };
const color = { field: "tag", type: "nominal" };

test("all kinds of Vega-Lite charts compile without warnings", () => {
    const specs: Record<string, object> = {
        bar: { mark: "bar", encoding: { x, y, color } },
        grouped: { mark: "bar", encoding: { x, y, color, xOffset: { field: "tag" } } },
        area: { mark: "area", encoding: { x, y, color } },
        donut: { mark: { type: "arc", innerRadius: 60 }, encoding: { theta: y, color } },
        heatmap: { mark: "rect", encoding: { x, y: color, color: y } },
        scatter: { mark: "point", encoding: { x: { field: "n", type: "quantitative" }, y, color } },
        box: { mark: "boxplot", encoding: { x: color, y } },
        histogram: { mark: "bar", encoding: { x: { bin: true, field: "spending" }, y: { aggregate: "count" } } },
        trend: { layer: [{ mark: "line", encoding: { x, y } }, { mark: "line", transform: [{ regression: "spending", on: "month" }], encoding: { x: { field: "month", type: "temporal" }, y } }] },
        fold: { transform: [{ fold: ["spending", "n"], as: ["kind", "amount"] }], mark: "line", encoding: { x, y: { field: "amount", type: "quantitative" }, color: { field: "kind" } } },
        facet: { facet: { field: "tag" }, spec: { mark: "bar", encoding: { x, y } } },
        concat: { hconcat: [{ mark: "bar", encoding: { x, y } }, { mark: "line", encoding: { x, y } }] },
        expression: { transform: [{ calculate: "datum.spending * 2", as: "double" }], mark: "bar", encoding: { x, y: { field: "double", type: "quantitative" } } },
    };
    for (const [name, spec] of Object.entries(specs))
        assert.deepEqual(compileChart(spec as never, chartRows(), columns).warnings, [], name);
});

test("charts can't load, link, embed or name missing columns", () => {
    const base = { mark: "bar", encoding: { x, y } };
    const bad: [object, RegExp][] = [
        [{ ...base, data: { url: "https://evil.example" } }, /data/],
        [{ layer: [{ ...base, data: { url: "x" } }] }, /data/],
        [{ mark: "image", encoding: { url: { value: "https://evil.example/x.png" } } }, /image/],
        [{ mark: { type: "bar", href: "https://evil.example" }, encoding: { x, y } }, /href/],
        [{ ...base, params: [{ name: "p", bind: { input: "range", element: "body" } }] }, /element/],
        [{ transform: [{ lookup: "tag", from: { data: { url: "x" }, key: "a" } }], ...base }, /from|data/],
        [{ mark: "bar", encoding: { x, y: { field: "spendng" } } }, /spendng/],
        [{ ...base, transform: [{ calculate: "datum.spending +", as: "z" }] }, /./],
    ];
    for (const [spec, message] of bad)
        assert.throws(() => compileChart(spec as never, chartRows(), columns), message);
});

const chart: Block = {
    type: "chart", title: "By month",
    data: { source: "summary", period: last3, group_by: ["month"], values: [spending] },
    spec: { mark: "bar", encoding: { x, y } },
};
const none = { saved: [], preview: null };

test("the AI gets errors to fix, and only valid dashboards are shown", () => {
    const make = (blocks: unknown, extra = {}) =>
        draftDashboard({ name: "Mine", blocks, ...extra }, context(), none);
    const error = (r: { draft?: unknown; result: unknown }) => {
        assert.equal(r.draft, undefined);
        return (r.result as { error: string }).error;
    };
    assert.match(error(make([{ type: "hologram" }])), /type/);
    assert.match(error(make([{ ...chart, spec: { mark: "bar", encoding: { x: { field: "nope" } } } }])), /Block 1.*nope/);
    assert.match(error(make([chart], { id: "missing" })), /missing/);
    const ok = make(JSON.stringify([chart, { type: "text", text: "Hello" }]));
    assert.equal(ok.draft!.blocks.length, 2);
    assert.equal((ok.draft!.blocks[1] as { written: string }).written, "2026-12-30");
    assert.doesNotMatch(JSON.stringify(ok.result), /9999|7777/);
    assert.deepEqual(columnsOf(chart.data as never), ["month", "spending"]);
    assert.match(JSON.stringify(getDashboardTool("preview", { saved: [], preview: ok.draft! })), /By month/);
    assert.match(JSON.stringify(getDashboardTool("x", none)), /Not found/);
});

test("saving keeps the last version, and renaming a tag updates dashboards", async () => {
    const db = new PGlite();
    await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
    const tagged: Block = {
        type: "table",
        data: { source: "transactions", period: "all", filters: { tags: ["travel"], search: ["Travel"] } },
    };
    let { list, id } = withDashboard([], { name: "One", blocks: [tagged] }, "id1");
    ({ list, id } = withDashboard(list, { id, name: "Two", blocks: [tagged, chart] }, "unused"));
    assert.equal(id, "id1");
    assert.equal(list.length, 1);
    assert.deepEqual([list[0].name, list[0].before!.name, list[0].before!.blocks.length], ["Two", "One", 1]);
    await setDashboards(db, list);
    await renameTag(db, "Travel", "Trips");
    const [saved] = await getDashboards(db);
    const filters = (saved.blocks[0] as { data: { filters: object } }).data.filters;
    assert.deepEqual(filters, { tags: ["Trips"], search: ["Travel"] });
});

test("the AI can write its own page, using the example it is given", () => {
    const html = HTML_HELP.slice(HTML_HELP.indexOf('<div class="grid">'));
    const by = (name: string, group_by: SummaryData["group_by"]) => ({
        name,
        data: { source: "summary", period: last3, group_by, values: [spending] },
    });
    const sources = [by("months", ["tag", "month"]), by("merchants", ["tag", "month", "merchant"])];
    const draft = (block: object) =>
        draftDashboard(
            { name: "Tags", blocks: [{ type: "html", sources, html, ...block }] },
            context(),
            { saved: [], preview: null },
        );
    const good = draft({});
    assert.ok(good.draft, JSON.stringify(good.result));
    assert.match(JSON.stringify(good.result), /"name":"merchants","row_count":\d+/);
    const fails = (block: object, why: RegExp) =>
        assert.match(JSON.stringify(draft(block).result), why);
    fails({ html: "<script>const a = ;</script>" }, /Script error/);
    fails({ html: '<script src="https://example.com/a.js"></script>' }, /can't load anything/);
    fails({ sources: [sources[0], sources[0]] }, /its own name/);
});

test("a page's data can't break out of its script, and its policy blocks the network", () => {
    const page = pageDocument(
        "<p>hi</p>",
        { rows: [{ merchant: "</script><script>alert(1)</script>" }] },
        "CAD",
        "https://site.example",
    );
    assert.ok(!page.includes("<script>alert(1)"));
    assert.match(page, /default-src 'none'/);
    assert.ok(!page.includes("vega.min.js"), "chart libraries load only when used");
});
