// Turns saved dashboard recipes into numbers. Runs in the browser, the server and tests.

import {
    addDays,
    formatCents,
    INCOME,
    merchantOf,
    splitNet,
    totals,
    TRANSFER,
    type Account,
    type Transaction,
} from "./core.ts";
import type {
    Block,
    BlockData,
    Filters,
    Format,
    Period,
    SummaryData,
} from "./dashboardSchema.ts";

export type Context = {
    accounts: Account[];
    transactions: Transaction[];
    tags: string[];
    currency: string;
    today: string;
};
export type Row = Record<string, string | number | null>;

const MAX_ROWS = 5000;
const DATE_UNITS = ["day", "week", "month", "year"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
type Unit = "day" | "week" | "month" | "year";

// ── Dates ────────────────────────────────────────────────────────────────────

const weekday = (iso: string) => (new Date(iso + "T00:00:00Z").getUTCDay() + 6) % 7;

function startOf(unit: Unit, iso: string) {
    if (unit === "week") return addDays(iso, -weekday(iso));
    if (unit === "month") return iso.slice(0, 7) + "-01";
    if (unit === "year") return iso.slice(0, 4) + "-01-01";
    return iso;
}

/** Moves by whole units; Mar 31 back a month is Feb 28, not Mar 3. */
function shift(iso: string, n: number, unit: Unit) {
    if (unit === "day" || unit === "week") return addDays(iso, unit === "week" ? n * 7 : n);
    const [y, m, d] = iso.split("-").map(Number);
    const months = y * 12 + (m - 1) + (unit === "year" ? n * 12 : n);
    const year = Math.floor(months / 12);
    const month = months - year * 12;
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month, Math.min(d, last))).toISOString().slice(0, 10);
}

const daysBetween = (from: string, to: string) =>
    Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

/** First and last day. The earlier period covers the same number of units, to the same point. */
export function resolvePeriod(p: Period, ctx: Context, previous = false) {
    if (p === "all") {
        if (previous) throw new Error('"previous" needs a period with a start, not "all"');
        return { from: ctx.transactions.at(-1)?.date ?? ctx.today, to: ctx.today };
    }
    if ("from" in p) {
        if (p.from > p.to) throw new Error("The period ends before it starts");
        const days = daysBetween(p.from, p.to);
        return previous
            ? { from: addDays(p.from, -days), to: addDays(p.from, -1) }
            : { from: p.from, to: p.to };
    }
    const current = startOf(p.unit, ctx.today);
    const from = shift(current, p.complete ? -p.last : 1 - p.last, p.unit);
    const to = p.complete ? addDays(current, -1) : ctx.today;
    if (!previous) return { from, to };
    return {
        from: shift(from, -p.last, p.unit),
        to: p.complete ? addDays(from, -1) : shift(to, -p.last, p.unit),
    };
}

// ── Filters ──────────────────────────────────────────────────────────────────

/** The accounts and transactions a dashboard can use: this currency, nothing hidden. */
export function scope(ctx: Context) {
    const accounts = ctx.accounts.filter((a) => !a.hidden && a.currency === ctx.currency);
    const ids = new Set(accounts.map((a) => a.id));
    return { accounts, transactions: ctx.transactions.filter((t) => ids.has(t.accountId)) };
}

/** Throws on names that don't exist, so a deleted tag shows an error rather than a wrong zero. */
function matcher(f: Filters, accounts: Account[], ctx: Context) {
    const tagSet = (names?: string[]) =>
        names &&
        new Set(
            names.map((n) => {
                const tag = ctx.tags.find((t) => t.toLowerCase() === n.toLowerCase());
                if (!tag) throw new Error(`There's no tag called "${n}"`);
                return tag;
            }),
        );
    const accountSet = (names?: string[]) =>
        names &&
        new Set(
            names.flatMap((n) => {
                const found = accounts.filter((a) =>
                    `${a.institution} ${a.name}`.toLowerCase().includes(n.toLowerCase()),
                );
                if (!found.length) throw new Error(`There's no account matching "${n}"`);
                return found.map((a) => a.id);
            }),
        );
    const upper = (list?: string[]) => list?.map((s) => s.toUpperCase());
    const [tags, notTags] = [tagSet(f.tags), tagSet(f.not_tags)];
    const [inAccounts, notAccounts] = [accountSet(f.accounts), accountSet(f.not_accounts)];
    const [merchants, notMerchants] = [upper(f.merchants), upper(f.not_merchants)];
    const [search, notSearch] = [upper(f.search), upper(f.not_search)];
    return (t: Transaction) => {
        const d = t.description.toUpperCase();
        const size = Math.abs(t.amountCents) / 100;
        return (
            (!tags || tags.has(t.category)) &&
            !notTags?.has(t.category) &&
            (!inAccounts || inAccounts.has(t.accountId)) &&
            !notAccounts?.has(t.accountId) &&
            (!merchants || merchants.includes(merchantOf(t.description))) &&
            !notMerchants?.includes(merchantOf(t.description)) &&
            (!search || search.some((s) => d.includes(s))) &&
            !notSearch?.some((s) => d.includes(s)) &&
            (f.min_amount === undefined || size >= f.min_amount) &&
            (f.max_amount === undefined || size <= f.max_amount) &&
            (!f.direction || (f.direction === "in") === t.amountCents > 0)
        );
    };
}

const wantsTransfers = (f: Filters = {}) =>
    f.include_transfers || f.tags?.some((t) => t.toLowerCase() === TRANSFER.toLowerCase());

// ── Formulas ─────────────────────────────────────────────────────────────────

/** Plain arithmetic, parsed by hand so nothing from the AI is ever run as code. */
export function calculate(formula: string, names: Record<string, number | null>) {
    const tokens = formula.match(/[a-z_][a-z0-9_]*|\d+(\.\d+)?|\S/gi) ?? [];
    let i = 0;
    type N = number | null;
    const both = (a: N, b: N, f: (a: number, b: number) => number): N =>
        a === null || b === null ? null : f(a, b);
    const atom = (): N => {
        const t = tokens[i++];
        if (t === "-") return both(0, atom(), (a, b) => a - b);
        if (t === "(") {
            const v = sum();
            if (tokens[i++] !== ")") throw new Error(`Missing ) in "${formula}"`);
            return v;
        }
        if (t && /^\d/.test(t)) return Number(t);
        if (t && Object.hasOwn(names, t)) return names[t];
        throw new Error(
            `Can't read "${t ?? "the end"}" in "${formula}". Names: ${Object.keys(names).join(", ")}`,
        );
    };
    const product = (): N => {
        let v = atom();
        while (tokens[i] === "*" || tokens[i] === "/") {
            const op = tokens[i++];
            const next = atom();
            v =
                op === "*"
                    ? both(v, next, (a, b) => a * b)
                    : next === 0
                      ? null
                      : both(v, next, (a, b) => a / b);
        }
        return v;
    };
    const sum = (): N => {
        let v = product();
        while (tokens[i] === "+" || tokens[i] === "-") {
            const op = tokens[i++];
            v = both(v, product(), (a, b) => (op === "+" ? a + b : a - b));
        }
        return v;
    };
    const result = sum();
    if (i < tokens.length) throw new Error(`Can't read "${tokens[i]}" in "${formula}"`);
    return result;
}

// ── Data ─────────────────────────────────────────────────────────────────────

type Value = SummaryData["values"][number];

function measure(v: Value, rows: Transaction[], accounts: Account[], all: Transaction[]): number | null {
    const sizes = () => rows.map((t) => Math.abs(t.amountCents));
    const add = (list: number[]) => list.reduce((s, n) => s + n, 0);
    switch (v.measure) {
        case "count":
            return rows.length;
        case "average":
            return rows.length ? Math.round(add(sizes()) / rows.length) / 100 : null;
        case "largest":
            return rows.length ? sizes().reduce((a, b) => Math.max(a, b)) / 100 : null;
        case "money_in":
            return add(rows.map((t) => Math.max(t.amountCents, 0))) / 100;
        case "money_out":
            return add(rows.map((t) => Math.max(-t.amountCents, 0))) / 100;
        case "kept_in_cash":
            return splitNet(rows, accounts, all).cash / 100;
        case "debt_paid_down":
            return splitNet(rows, accounts, all).debtPaid / 100;
        case "cards_paid_down":
            return splitNet(rows, accounts, all).cardsPaid / 100;
        default:
            return totals(rows)[v.measure] / 100;
    }
}

// Local midnight, not UTC: a bare date would show as the day before in Canada.
const stamp = (iso: string) => `${iso}T00:00:00`;

function summarize(d: SummaryData, ctx: Context): Row[] {
    const { accounts, transactions } = scope(ctx);
    const names = new Map(accounts.map((a) => [a.id, a.name]));
    const groups = d.group_by ?? [];
    if (new Set(groups).size < groups.length) throw new Error("group_by has a repeat");
    const dated = groups.filter((g) => DATE_UNITS.includes(g)) as Unit[];
    if (dated.length > 1) throw new Error("Group by only one of day, week, month or year");
    const unit = dated[0];
    const columns = [...d.values, ...(d.formulas ?? [])].map((v) => v.name);
    if (new Set([...groups, ...columns, "days"]).size < groups.length + columns.length + 1)
        throw new Error("Every value and formula needs its own name, different from the groups");
    const window = resolvePeriod(d.period, ctx);

    const picked = d.values.map((v) => {
        const whole = ["kept_in_cash", "debt_paid_down", "cards_paid_down"].includes(v.measure);
        if (whole && (v.filters || groups.some((g) => !DATE_UNITS.includes(g))))
            throw new Error(`${v.measure} only works for everything: no filters or tag, merchant or account groups`);
        if (v.previous && unit) throw new Error('"previous" can\'t be combined with a date group');
        if (v.running && (!unit || v.measure === "average" || v.measure === "largest"))
            throw new Error('"running" needs a date group and a measure that adds up');
        const { from, to } = v.previous ? resolvePeriod(d.period, ctx, true) : window;
        const match = matcher(v.filters ?? {}, accounts, ctx);
        // totals() and splitNet() handle transfers themselves.
        const all = whole || v.measure.startsWith("money_") || wantsTransfers(v.filters);
        return transactions.filter(
            (t) =>
                t.date >= from &&
                t.date <= to &&
                (all || t.category !== TRANSFER) &&
                // Otherwise income shows up as a tag with zero spending, and the reverse.
                (v.measure !== "spending" || t.category !== INCOME) &&
                (v.measure !== "income" || t.category === INCOME) &&
                match(t),
        );
    });

    const keyOf: Record<string, (t: Transaction) => string> = {
        weekday: (t) => WEEKDAYS[weekday(t.date)],
        tag: (t) => t.category,
        merchant: (t) => merchantOf(t.description),
        account: (t) => names.get(t.accountId)!,
    };
    if (unit) keyOf[unit] = (t) => startOf(unit, t.date);

    if (d.top) {
        const last = groups.findLast((g) => ["tag", "merchant", "account"].includes(g));
        if (!last) throw new Error('"top" needs a tag, merchant or account group');
        const original = keyOf[last];
        const each = new Map<string, Transaction[]>();
        for (const t of picked[0]) {
            const k = original(t);
            each.set(k, [...(each.get(k) ?? []), t]);
        }
        const keep = new Set(
            [...each]
                .map(([k, rows]) => [k, measure(d.values[0], rows, accounts, transactions) ?? 0] as const)
                .sort((a, b) => b[1] - a[1])
                .slice(0, d.top.count)
                .map(([k]) => k),
        );
        if (d.top.other) keyOf[last] = (t) => (keep.has(original(t)) ? original(t) : "Other");
        else picked.forEach((rows, i) => (picked[i] = rows.filter((t) => keep.has(original(t)))));
    }

    // One bucket per combination of groups, holding each value's transactions.
    const buckets = new Map<string, Transaction[][]>();
    const bucket = (key: string[]) => {
        const k = JSON.stringify(key);
        if (!buckets.has(k)) buckets.set(k, d.values.map(() => []));
        return buckets.get(k)!;
    };
    picked.forEach((rows, i) => {
        for (const t of rows) bucket(groups.map((g) => keyOf[g](t)))[i].push(t);
    });
    if (!groups.length) bucket([]);
    if (unit) {
        // Quiet days and months are zeros, not gaps.
        const at = groups.indexOf(unit);
        const others = new Set(
            [...buckets.keys()].map((k) => JSON.stringify(JSON.parse(k).toSpliced(at, 1))),
        );
        if (groups.length === 1) others.add("[]");
        const first = transactions.at(-1)?.date ?? window.from;
        const end = window.to < ctx.today ? window.to : ctx.today;
        const dates: string[] = [];
        for (
            let day = startOf(unit, window.from > first ? window.from : first);
            day <= end && dates.length <= MAX_ROWS;
            day = shift(day, 1, unit)
        )
            dates.push(day);
        if (dates.length * others.size > MAX_ROWS)
            throw new Error("Too many rows. Group by a longer unit, or use top");
        for (const o of others)
            for (const day of dates) bucket(JSON.parse(o).toSpliced(at, 0, day));
    }

    const order = (g: string, v: string) => (g === "weekday" ? String(WEEKDAYS.indexOf(v)) : v);
    let rows: Row[] = [...buckets]
        .map(([k, lists]) => {
            const key: string[] = JSON.parse(k);
            const row: Row = {};
            groups.forEach((g, i) => (row[g] = g === unit ? stamp(key[i]) : key[i]));
            d.values.forEach((v, i) => (row[v.name] = measure(v, lists[i], accounts, transactions)));
            return row;
        })
        .sort((a, b) => {
            for (const g of groups.filter((g) => g === unit || g === "weekday")) {
                const c = order(g, String(a[g])).localeCompare(order(g, String(b[g])));
                if (c) return c;
            }
            const v = d.values[0].name;
            return Number(b[v] ?? 0) - Number(a[v] ?? 0);
        });
    if (rows.length > MAX_ROWS) throw new Error("Too many rows. Use top or fewer groups");

    const cents = (n: number) => Math.round(n * 100) / 100;
    for (const v of d.values.filter((v) => v.running)) {
        const sums = new Map<string, number>();
        for (const row of rows) {
            const k = JSON.stringify(groups.filter((g) => g !== unit).map((g) => row[g]));
            sums.set(k, cents((sums.get(k) ?? 0) + Number(row[v.name])));
            row[v.name] = sums.get(k)!;
        }
    }
    const totalsOf = Object.fromEntries(
        d.values.map((v) => [
            `total_${v.name}`,
            cents(rows.reduce((s, r) => s + Number(r[v.name] ?? 0), 0)),
        ]),
    );
    const days = daysBetween(window.from, window.to);
    for (const row of rows)
        for (const f of d.formulas ?? []) {
            const known: Record<string, number | null> = { ...totalsOf, days };
            for (const c of columns) if (c in row) known[c] = row[c] as number | null;
            row[f.name] = calculate(f.formula, known);
        }
    if (d.sort) {
        const { by, order: direction } = d.sort;
        if (!groups.includes(by as never) && !columns.includes(by))
            throw new Error(`Can't sort by "${by}"`);
        const sign = direction === "asc" ? 1 : -1;
        rows.sort((a, b) =>
            typeof a[by] === "string"
                ? sign * order(by, String(a[by])).localeCompare(order(by, String(b[by])))
                : sign * (Number(a[by] ?? 0) - Number(b[by] ?? 0)),
        );
    }
    if (d.limit) rows = rows.slice(0, d.limit);
    return rows;
}

/** Throws an Error with a readable message when the recipe can't be worked out. */
export function runData(d: BlockData, ctx: Context): Row[] {
    if (d.source === "summary") return summarize(d, ctx);
    const { accounts, transactions } = scope(ctx);
    if (d.source === "accounts")
        return accounts.map((a) => ({
            account: a.name,
            institution: a.institution,
            type: a.kind === "credit" ? "card or loan" : "bank",
            balance: a.balanceCents === null ? null : a.balanceCents / 100,
            as_of: a.balanceDate && stamp(a.balanceDate),
        }));
    const { from, to } = resolvePeriod(d.period, ctx);
    const match = matcher(d.filters ?? {}, accounts, ctx);
    const names = new Map(accounts.map((a) => [a.id, a.name]));
    const rows = transactions.filter(
        (t) =>
            t.date >= from &&
            t.date <= to &&
            (wantsTransfers(d.filters) || t.category !== TRANSFER) &&
            match(t),
    );
    if (d.sort === "oldest") rows.reverse();
    if (d.sort === "largest")
        rows.sort((a, b) => Math.abs(b.amountCents) - Math.abs(a.amountCents));
    return rows.slice(0, d.limit ?? 100).map((t) => ({
        date: stamp(t.date),
        amount: Math.abs(t.amountCents) / 100,
        signed: t.amountCents / 100,
        description: t.description,
        merchant: merchantOf(t.description),
        tag: t.category,
        account: names.get(t.accountId)!,
    }));
}

export function columnsOf(d: BlockData): string[] {
    if (d.source === "accounts") return ["account", "institution", "type", "balance", "as_of"];
    if (d.source === "transactions")
        return ["date", "amount", "signed", "description", "merchant", "tag", "account"];
    return [
        ...(d.group_by ?? []),
        ...d.values.map((v) => v.name),
        ...(d.formulas ?? []).map((f) => f.name),
    ];
}

// ── Display ──────────────────────────────────────────────────────────────────

export function formatValue(
    v: string | number | null | undefined,
    format: Format | undefined,
    currency: string,
): string {
    if (v === null || v === undefined) return "–";
    if (typeof v === "string") return v;
    if (format === "percent")
        return v.toLocaleString("en-CA", { style: "percent", maximumFractionDigits: 1 });
    if (format === "number") return v.toLocaleString("en-CA", { maximumFractionDigits: 2 });
    return formatCents(Math.round(v * 100), currency);
}

/** Money unless it's a count, or a formula, whose unit only the AI knows. */
export function defaultFormat(d: BlockData, column: string): Format {
    if (d.source !== "summary") return "money";
    const plain =
        d.formulas?.some((f) => f.name === column) ||
        d.values.some((v) => v.name === column && v.measure === "count");
    return plain ? "number" : "money";
}

/** Dates in a table read as "Nov 2026" when grouped by month. */
export function formatDate(value: string, column: string) {
    const date = new Date(value.slice(0, 10) + "T00:00:00Z");
    if (column === "year") return value.slice(0, 4);
    return date.toLocaleDateString("en-CA", {
        timeZone: "UTC",
        year: "numeric",
        month: "short",
        day: column === "month" ? undefined : "numeric",
    });
}

function pick(row: Row, column: string) {
    if (!Object.hasOwn(row, column))
        throw new Error(`"${column}" isn't one of: ${Object.keys(row).join(", ") || "(no values)"}`);
    return row[column];
}

/** Swaps {{name}} and {{name|percent}} for live figures. */
export function fillText(text: string, data: SummaryData | undefined, row: Row, currency: string) {
    return text.replace(
        /\{\{\s*([a-z0-9_]+)\s*(?:\|\s*(money|number|percent)\s*)?\}\}/g,
        (_, name: string, format?: Format) =>
            formatValue(
                pick(row, name),
                format ?? (data && defaultFormat(data, name)),
                currency,
            ),
    );
}

/** Works a block out completely, so mistakes surface before anything is shown or saved. */
export function runBlock(
    block: Block,
    ctx: Context,
): { rows: Row[]; text?: string; sources?: Record<string, Row[]> } {
    if (block.type === "money_flow") {
        resolvePeriod(block.period, ctx);
        return { rows: [] as Row[] };
    }
    if (block.type === "html") {
        const sources = Object.fromEntries(block.sources.map((s) => [s.name, runData(s.data, ctx)]));
        if (Object.keys(sources).length < block.sources.length)
            throw new Error("Every source needs its own name");
        return { rows: [] as Row[], sources };
    }
    const single = block.type === "text" || block.type === "number" || block.type === "goal";
    if (single && block.data?.group_by?.length)
        throw new Error(`A ${block.type} block can't use group_by`);
    const rows = block.data ? runData(block.data, ctx) : [{}];
    if (block.type === "text")
        return { rows, text: fillText(block.text, block.data, rows[0], ctx.currency) };
    if (block.type === "number") {
        pick(rows[0], block.value);
        if (block.compare) pick(rows[0], block.compare);
    }
    if (block.type === "goal") {
        pick(rows[0], block.value);
        if (typeof block.target === "string") pick(rows[0], block.target);
    }
    if (block.type === "table")
        for (const c of block.columns ?? [])
            if (!columnsOf(block.data).includes(c.field))
                throw new Error(`"${c.field}" isn't one of: ${columnsOf(block.data).join(", ")}`);
    return { rows };
}

/** Keeps saved dashboards working when a tag is renamed. */
export function renameTagIn<T>(value: T, from: string, to: string): T {
    if (Array.isArray(value)) return value.map((v) => renameTagIn(v, from, to)) as T;
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [
            k,
            (k === "tags" || k === "not_tags") && Array.isArray(v)
                ? v.map((t) => (String(t).toLowerCase() === from.toLowerCase() ? to : t))
                : renameTagIn(v, from, to),
        ]),
    ) as T;
}
