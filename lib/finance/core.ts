// Pure finance logic: safe to import from the browser, the server and tests.

export type Kind = "bank" | "credit";

export type Account = {
    id: string;
    name: string;
    institution: string;
    kind: Kind;
    currency: string;
    balanceCents: number | null;
    balanceDate: string | null;
    source: "simplefin" | "csv";
    hidden: boolean;
    csvMapping: CsvMapping | null;
};

export type Transaction = {
    id: number;
    accountId: string;
    date: string; // YYYY-MM-DD
    amountCents: number; // negative = money out
    description: string;
    category: string;
};

export type Rule = { pattern: string; category: string };

export const INCOME = "Income";
export const TRANSFER = "Transfers & card payments";
export const UNCATEGORIZED = "Uncategorized";
/** Tags the totals depend on, so they can't be renamed or deleted. */
export const FIXED_TAGS = [INCOME, TRANSFER, UNCATEGORIZED];
const STARTER_TAGS = [
    "Groceries",
    "Eating out",
    "Transport",
    "Housing",
    "Utilities & phone",
    "Subscriptions",
    "Shopping",
    "Health",
    "Entertainment",
    "Travel",
    "Insurance",
    "Loan payments",
    "Fees & interest",
    "E-transfers",
    "Cash",
];

/** Starter tag → your name for it, or Uncategorized once you delete it. */
export type TagNames = Record<string, string>;

/** Every tag you can pick: starters under your names, your own, then the fixed ones. */
export function tagList(names: TagNames, used: string[]): string[] {
    const mine = new Set([...STARTER_TAGS.map((s) => names[s] ?? s), ...used]);
    FIXED_TAGS.forEach((t) => mine.delete(t));
    return [...[...mine].sort((a, b) => a.localeCompare(b)), ...FIXED_TAGS];
}

/** Points starters now called `from` at `to`. */
export function renameStarters(names: TagNames, from: string, to: string): TagNames {
    const next = { ...names };
    for (const s of STARTER_TAGS) if ((names[s] ?? s) === from) next[s] = to;
    return next;
}

// ── Money ────────────────────────────────────────────────────────────────────

/** "$1,234.56", "(12.00)", "12.00-", "-5" → cents. null when it isn't a number. */
export function parseCents(raw: string): number | null {
    let s = raw.replace(/[\s$,]|CAD|USD/gi, "").replace(/[−–]/g, "-");
    let negative = false;
    if (/^\(.*\)$/.test(s)) {
        negative = true;
        s = s.slice(1, -1);
    }
    if (s.endsWith("-")) s = "-" + s.slice(0, -1);
    const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
    if (!m || !(m[2] || m[3])) return null;
    if (m[1] === "-") negative = !negative;
    const cents =
        Number(m[2] || 0) * 100 + Math.round(Number(`0.${m[3] || 0}`) * 100);
    if (!Number.isSafeInteger(cents)) return null;
    return negative && cents !== 0 ? -cents : cents;
}

export function formatCents(cents: number, currency: string, whole = false) {
    return new Intl.NumberFormat("en-CA", {
        style: "currency",
        currency: /^[A-Z]{3}$/.test(currency) ? currency : "CAD",
        maximumFractionDigits: whole ? 0 : 2,
        minimumFractionDigits: whole ? 0 : 2,
    }).format(cents / 100);
}

// ── Dates ────────────────────────────────────────────────────────────────────

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

export function isIsoDate(s: unknown): s is string {
    if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(s + "T00:00:00Z");
    return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function parseDate(raw: string, dayFirst: boolean): string | null {
    const s = raw.trim();
    let y, m, d;
    let match;
    if ((match = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})$/.exec(s))) {
        [, y, m, d] = match;
    } else if ((match = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s))) {
        [, m, d, y] = match;
        if (dayFirst) [m, d] = [d, m];
    } else if (
        (match = /^(\d{1,2})[\s-]([a-z]{3})[a-z]*\.?,?[\s-](\d{4})$/i.exec(s))
    ) {
        [, d, m, y] = match;
    } else if (
        (match = /^([a-z]{3})[a-z]*\.?\s(\d{1,2}),?\s(\d{4})$/i.exec(s))
    ) {
        [, m, d, y] = match;
    } else return null;
    if (/[a-z]/i.test(m)) m = String(MONTHS.indexOf(m.toLowerCase()) + 1);
    const iso = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    return isIsoDate(iso) ? iso : null;
}

export function addDays(iso: string, days: number) {
    const d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

export function monthRange(month: string): { from: string; to: string } {
    const [y, m] = month.split("-").map(Number);
    return {
        from: `${month}-01`,
        to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10),
    };
}

// ── CSV ──────────────────────────────────────────────────────────────────────

export type CsvMapping = {
    hasHeader: boolean;
    dayFirst: boolean;
    date: number;
    description: number;
    description2: number | null;
    /** Either one signed amount column, or separate money-out / money-in columns. */
    amount: number | null;
    debit: number | null;
    credit: number | null;
    /** For exports (often credit cards) that show purchases as positive. */
    flip: boolean;
};

export type CsvRow = { date: string; description: string; amountCents: number };
export type CsvError = { line: number; reason: string; text: string };

export function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;
    const s = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quoted) {
            if (c !== '"') cell += c;
            else if (s[i + 1] === '"') {
                cell += '"';
                i++;
            } else quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === ",") {
            row.push(cell);
            cell = "";
        } else if (c === "\n" || c === "\r") {
            if (c === "\r" && s[i + 1] === "\n") i++;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = "";
        } else cell += c;
    }
    row.push(cell);
    rows.push(row);
    return rows.filter((r) => r.some((c) => c.trim()));
}

export function guessMapping(rows: string[][]): CsvMapping {
    const first = (rows[0] ?? []).map((c) => c.trim().toLowerCase());
    const hasHeader = !first.some((c) => parseDate(c, false) || parseDate(c, true));
    const find = (re: RegExp) => {
        const i = hasHeader ? first.findIndex((c) => re.test(c)) : -1;
        return i < 0 ? null : i;
    };
    const debit = find(/debit|withdraw|money out/);
    const credit = find(/^credit|deposit|money in/);
    const split = debit !== null && credit !== null;
    const sample = rows[hasHeader ? 1 : 0] ?? [];
    const dateCol = sample.findIndex(
        (c) => parseDate(c, false) || parseDate(c, true),
    );
    const date = find(/^(transaction )?date/) ?? Math.max(dateCol, 0);
    // Without a header, assume the common "date, description, out, in" layout.
    const bare = !hasHeader && sample.length >= 4;
    return {
        hasHeader,
        dayFirst: false,
        date,
        description: find(/description|merchant|payee|details/) ?? date + 1,
        description2: find(/description 2/),
        amount: split || bare ? null : (find(/amount|cad\$/) ?? date + 2),
        debit: split ? debit : bare ? date + 2 : null,
        credit: split ? credit : bare ? date + 3 : null,
        flip: false,
    };
}

export function mapCsv(rows: string[][], m: CsvMapping) {
    const good: CsvRow[] = [];
    const errors: CsvError[] = [];
    rows.forEach((r, i) => {
        if (m.hasHeader && i === 0) return;
        const fail = (reason: string) =>
            errors.push({ line: i + 1, reason, text: r.join(", ").slice(0, 200) });
        const cell = (n: number | null) => (n === null ? "" : (r[n] ?? "").trim());
        const date = parseDate(cell(m.date), m.dayFirst);
        if (!date) return fail("Unreadable date");
        const description = [cell(m.description), cell(m.description2)]
            .filter(Boolean)
            .join(" ")
            .replace(/\s+/g, " ")
            .slice(0, 500);
        if (!description) return fail("Missing description");
        let cents: number | null;
        if (m.amount !== null) cents = parseCents(cell(m.amount));
        else {
            const out = cell(m.debit) ? parseCents(cell(m.debit)) : 0;
            const into = cell(m.credit) ? parseCents(cell(m.credit)) : 0;
            const empty = !cell(m.debit) && !cell(m.credit);
            cents =
                empty || out === null || into === null
                    ? null
                    : Math.abs(into) - Math.abs(out);
        }
        if (cents === null) return fail("Unreadable amount");
        good.push({ date, description, amountCents: m.flip ? 0 - cents : cents });
    });
    return { rows: good, errors };
}

/** Numbers identical rows 0, 1, 2… so repeat purchases survive but re-imports don't duplicate. */
export function withOccurrence(rows: CsvRow[]) {
    const seen = new Map<string, number>();
    return rows.map((r) => {
        const key = `${r.date}|${r.description.toUpperCase()}|${r.amountCents}`;
        const n = seen.get(key) ?? 0;
        seen.set(key, n + 1);
        return { ...r, key: `${key}|${n}` };
    });
}

// ── Categories ───────────────────────────────────────────────────────────────

// First match wins, so transfers come before everything else. RBC's "online banking
// loan payment" pays your own credit line; other loan payments count as spending.
const STARTER_RULES: [RegExp, string][] = [
    [
        /payment[ -]*(thank you|received)|paiement.*merci|credit card (payment|pymt)|\b(visa|mastercard|mc|amex|american express)\b.*\b(payment|pymt|pmt|bill)\b|\b(payment|pymt|pmt|bill pay\w*)\b.*\b(visa|mastercard|amex|american express)\b|online (banking )?transfer|online banking loan payment|(?<!\be[- ]?)\btfr[- ]|(?<!\be[- ]?)transfer (to|from)/i,
        TRANSFER,
    ],
    [/payroll|direct deposit|salary|\bpay\s?deposit|gst\/?hst|tax refund/i, INCOME],
    [/\be[- ]?(transfer|tfr|trf)/i, "E-transfers"],
    [/\bln pymt\b|\bloan (payment|pymt|pmt)/i, "Loan payments"],
    [/\batm\b|cash withdrawal|abm withdrawal/i, "Cash"],
    [/uber\s?\*?\s?eats|doordash|skip ?the ?dishes|restaurant|mcdonald|tim hortons|starbucks|subway|pizza|cafe|coffee|sushi|\bpub\b|\bgrill\b|a&w|wendy|burger|shawarma|bistro|bakery/i, "Eating out"],
    [/loblaw|sobeys|\bmetro\b|no ?frills|farm boy|food basics|freshco|longo|costco wholesale|walmart|superstore|safeway|iga\b|grocer|whole foods|save.?on.?foods|askews/i, "Groceries"],
    [/uber|lyft|presto|oc ?transpo|\bttc\b|via rail|petro|esso|shell|ultramar|canadian tire gas|parking|\bgas\b|canco|centex|car wash|auto parts/i, "Transport"],
    [/netflix|spotify|disney|crave|apple\.com\/bill|google \*|youtube|openai|anthropic|claude|github|patreon|prime member|name-?cheap|vercel|\brailway\b|amazon web services/i, "Subscriptions"],
    [/rogers|\bbell\b|telus|fido|koodo|freedom mobile|virgin plus|hydro|enbridge|internet|utilit/i, "Utilities & phone"],
    [/insurance|assurance|manulife|sun ?life|intact|balanceprotector/i, "Insurance"],
    [/\brent\b|mortgage|condo fee|property tax/i, "Housing"],
    [/pharm|shoppers drug|rexall|dental|dentist|clinic|physio|optical|medical/i, "Health"],
    [/air canada|westjet|porter air|airbnb|hotel|expedia|booking\.com|marriott|hilton/i, "Travel"],
    [/cineplex|ticketmaster|steam|playstation|nintendo|xbox|\blcbo\b|beer store|liquor|cannabis/i, "Entertainment"],
    [/amazon|amzn|best buy|ikea|canadian tire|home depot|winners|indigo|etsy|ebay|dollarama|apple\.com\/ca|staples|pet valu|hardware|\bgift\b/i, "Shopping"],
    [/\bfee\b|\bfees\b|interest charge|purchase interest|overdraft interest|^interest$|service charge|nsf/i, "Fees & interest"],
];

export function categorize(
    description: string,
    amountCents: number,
    kind: Kind,
    rules: Rule[],
): string {
    const d = description.toUpperCase();
    // Most specific of your own rules wins.
    const own = rules
        .filter((r) => d.includes(r.pattern.toUpperCase()))
        .sort((a, b) => b.pattern.length - a.pattern.length)[0];
    if (own) return own.category;
    // Money arriving on a card or credit line as a "payment" came from you.
    if (kind === "credit" && amountCents > 0 && /payment|\bpmt\b/i.test(description))
        return TRANSFER;
    for (const [re, category] of STARTER_RULES)
        if (re.test(description)) return category;
    return amountCents > 0 && kind === "bank" ? INCOME : UNCATEGORIZED;
}

const MATCHABLE = new Set([TRANSFER, "E-transfers", "Loan payments", INCOME, UNCATEGORIZED]);
const MATCH_DAYS = 4;

type Movable = {
    accountId: string;
    currency?: string;
    date: string;
    amountCents: number;
};

/** Pairs the same amount leaving one account and arriving in another within a few days. */
// ponytail: greedy and O(outs × ins); index by amount if history gets huge.
function pairTransfers<T extends Movable>(rows: T[]): [out: T, into: T][] {
    const ins = rows.filter((r) => r.amountCents > 0);
    const outs = rows
        .filter((r) => r.amountCents < 0)
        .sort((a, b) => a.date.localeCompare(b.date));
    const gap = (a: string, b: string) =>
        Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
    const used = new Set<T>();
    const pairs: [T, T][] = [];
    for (const out of outs) {
        const best = ins
            .filter(
                (i) =>
                    !used.has(i) &&
                    i.amountCents === -out.amountCents &&
                    i.accountId !== out.accountId &&
                    i.currency === out.currency &&
                    gap(i.date, out.date) <= MATCH_DAYS,
            )
            .sort((a, b) => gap(a.date, out.date) - gap(b.date, out.date))[0];
        if (!best) continue;
        used.add(best);
        pairs.push([out, best]);
    }
    return pairs;
}

/**
 * Finds money moved between your own accounts. Returns the category for both sides:
 * a transfer, except that paying interest on your own credit line is a real cost.
 */
export function matchTransfers(
    rows: (Movable & { id: string; category: string; description: string })[],
): Map<string, string> {
    const matched = new Map<string, string>();
    for (const [out, into] of pairTransfers(rows.filter((r) => MATCHABLE.has(r.category)))) {
        matched.set(into.id, TRANSFER);
        matched.set(
            out.id,
            /interest/i.test(into.description) ? "Fees & interest" : TRANSFER,
        );
    }
    return matched;
}

export function guessKind(name: string): Kind {
    return /visa|master ?card|amex|american express|credit card|cobalt|platinum|\bcard\b|credit line|line of credit|\bloans?\b/i.test(
        name,
    )
        ? "credit"
        : "bank";
}

/** Rough merchant name: "SQ *TIM HORTONS #1234 OTTAWA" → "TIM HORTONS". */
export function merchantOf(description: string): string {
    const words = description
        .toUpperCase()
        .replace(/^(SQ|TST|PAYPAL|SP|PP)\s*\*\s*/, "")
        .replace(/\*/g, " ")
        .trim()
        .split(/\s+/);
    const cut = words.findIndex((w, i) => i > 0 && /[\d#]/.test(w));
    return (cut < 0 ? words : words.slice(0, cut)).slice(0, 4).join(" ");
}

/** Rule text to suggest: the merchant name, cut back until the description contains it. */
export function patternFor(description: string): string {
    const d = description.toUpperCase();
    const words = merchantOf(description).split(" ");
    while (words.length && !d.includes(words.join(" "))) words.pop();
    const found = words.join(" ");
    return found.length >= 3 ? found : d.trim().slice(0, 100);
}

// ── Filtering and totals (shared by the dashboard and the AI chat) ───────────

export type Filter = {
    from?: string;
    to?: string;
    accountId?: string;
    category?: string;
    merchant?: string;
    search?: string;
};

export function filterTransactions(all: Transaction[], f: Filter) {
    const q = f.search?.trim().toUpperCase();
    return all.filter(
        (t) =>
            (!f.from || t.date >= f.from) &&
            (!f.to || t.date <= f.to) &&
            (!f.accountId || t.accountId === f.accountId) &&
            (!f.category || t.category === f.category) &&
            (!f.merchant || merchantOf(t.description) === f.merchant) &&
            (!q || t.description.toUpperCase().includes(q)),
    );
}

/**
 * Income is the Income category. Spending is everything else except transfers,
 * net of refunds. Transfers are ignored so paying a card isn't counted twice.
 */
export function totals(transactions: Transaction[]) {
    let income = 0;
    let spending = 0;
    for (const t of transactions) {
        if (t.category === TRANSFER) continue;
        if (t.category === INCOME) income += t.amountCents;
        else spending -= t.amountCents;
    }
    return { income, spending, net: income - spending };
}

/** Credit lines and loans, as opposed to cards used for shopping. */
// ponytail: goes by the account's name; add a setting if a bank's naming ever fools it.
export const isLoan = (a: Pick<Account, "kind" | "name">) =>
    a.kind === "credit" && /loan|line of credit|credit line|mortgage|heloc|\bloc\b/i.test(a.name);

const pairCache = new WeakMap<Transaction[], [Transaction, Transaction][]>();
function transferPairs(all: Transaction[]) {
    let pairs = pairCache.get(all);
    if (!pairs) pairCache.set(all, (pairs = pairTransfers(all.filter((t) => t.category === TRANSFER))));
    return pairs;
}

/**
 * Splits what's left after spending into cash that stayed in your bank accounts, credit
 * lines and loans paid down (negative = borrowed), and cards paid beyond new purchases
 * (negative = charged more than you paid). Only meaningful across all accounts.
 * `all` lets a payment match its other side just outside the period. Payments still on
 * the way count under cards.
 */
export function splitNet(transactions: Transaction[], accounts: Account[], all = transactions) {
    const bank = new Set(accounts.filter((a) => a.kind === "bank").map((a) => a.id));
    const loans = new Set(accounts.filter(isLoan).map((a) => a.id));
    const period = new Set(transactions);
    let cash = 0;
    let debtPaid = 0;
    for (const t of transactions) {
        if (bank.has(t.accountId)) cash += t.amountCents;
        // Interest or purchases charged to the line itself.
        else if (loans.has(t.accountId) && t.category !== TRANSFER) debtPaid += t.amountCents;
    }
    // Dated by the bank's side, like the cash.
    for (const [out, into] of transferPairs(all)) {
        if (bank.has(out.accountId) && loans.has(into.accountId) && period.has(out))
            debtPaid += into.amountCents;
        if (loans.has(out.accountId) && bank.has(into.accountId) && period.has(into))
            debtPaid -= into.amountCents;
    }
    return { cash, debtPaid, cardsPaid: totals(transactions).net - cash - debtPaid };
}

export function groupTotals(
    transactions: Transaction[],
    key: (t: Transaction) => string,
) {
    const groups = new Map<string, Transaction[]>();
    for (const t of transactions) {
        if (t.category === TRANSFER) continue;
        const k = key(t);
        const g = groups.get(k);
        if (g) g.push(t);
        else groups.set(k, [t]);
    }
    return [...groups].map(([name, ts]) => ({
        name,
        count: ts.length,
        ...totals(ts),
    }));
}

export type FlowNode = {
    id: string;
    name: string;
    kind: "in" | "borrowed" | "unknown-in" | "bank" | "spending" | "debt" | "kept" | "unknown";
};
export type FlowLink = { from: FlowNode; to: FlowNode; cents: number };

const TOP_TAGS = 3;

/**
 * How money moved through your bank accounts: in, between them, and out. Each bank
 * account balances exactly, so "stayed" less "from your balance" is cash kept.
 * Expects one currency and every account, filtered by nothing but dates.
 */
export function moneyFlow(rows: Transaction[], accounts: Account[]): FlowLink[] {
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const isBank = (id: string) => byId.get(id)?.kind === "bank";
    const links = new Map<string, FlowLink>();
    const add = (from: FlowNode, to: FlowNode, cents: number) => {
        const key = `${from.id}>${to.id}`;
        const link = links.get(key) ?? { from, to, cents: 0 };
        link.cents += cents;
        links.set(key, link);
    };
    const node = (kind: FlowNode["kind"], name: string, id = name): FlowNode => ({
        id: `${kind}:${id}`,
        name,
        kind,
    });
    const account = (id: string) => node("bank", byId.get(id)!.name, id);

    const transfers = rows.filter((t) => t.category === TRANSFER);
    const paired = new Set<Transaction>();
    const between = new Map<string, number>();
    for (const [out, into] of pairTransfers(transfers)) {
        paired.add(out).add(into);
        const [a, b] = [out.accountId, into.accountId];
        const cents = into.amountCents;
        if (isBank(a) && isBank(b)) {
            // Money sent back and forth is netted into one direction.
            const [x, y] = [a, b].sort();
            const key = JSON.stringify([x, y]);
            between.set(key, (between.get(key) ?? 0) + (a === x ? cents : -cents));
        } else if (isBank(a)) add(account(a), node("debt", byId.get(b)!.name, b), cents);
        else if (isBank(b))
            add(node("borrowed", `Borrowed: ${byId.get(a)!.name}`, a), account(b), cents);
    }
    for (const [key, cents] of between) {
        const [x, y] = JSON.parse(key).map(account);
        if (cents > 0) add(x, y, cents);
        if (cents < 0) add(y, x, -cents);
    }

    const cash = rows.filter((t) => isBank(t.accountId));
    for (const t of cash)
        if (t.category === TRANSFER && !paired.has(t)) {
            if (t.amountCents < 0)
                add(account(t.accountId), node("unknown", "Unmatched transfers out"), -t.amountCents);
            else add(node("unknown-in", "Unmatched transfers in"), account(t.accountId), t.amountCents);
        }

    // Everything else, net of refunds, by account and tag.
    const spent = cash.filter((t) => t.category !== TRANSFER && t.category !== INCOME);
    const top = groupTotals(spent, (t) => t.category)
        .filter((g) => g.spending > 0)
        .sort((a, b) => b.spending - a.spending)
        .slice(0, TOP_TAGS)
        .map((g) => g.name);
    for (const id of new Set(cash.map((t) => t.accountId))) {
        const mine = cash.filter((t) => t.accountId === id);
        const sums = new Map<string, number>();
        for (const t of mine) {
            if (t.category === TRANSFER) continue;
            const name =
                t.category === INCOME || top.includes(t.category) ? t.category : "Other spending";
            sums.set(name, (sums.get(name) ?? 0) + t.amountCents);
        }
        for (const [name, cents] of sums) {
            if (cents < 0) add(account(id), node("spending", name), -cents);
            if (cents > 0)
                add(node("in", name === INCOME ? INCOME : "Refunds"), account(id), cents);
        }
        const change = mine.reduce((sum, t) => sum + t.amountCents, 0);
        if (change > 0) add(account(id), node("kept", "Stayed in accounts"), change);
        if (change < 0) add(node("unknown-in", "From your balance"), account(id), -change);
    }
    return [...links.values()];
}
