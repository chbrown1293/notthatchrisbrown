import { addDays, INCOME, isLoan, merchantOf, moneyFlow, TRANSFER, type Account, type Transaction } from "./core.ts";

const RHYTHMS = [
    { name: "every week", from: 6, to: 8 },
    { name: "every two weeks", from: 13, to: 15 },
    { name: "every month", from: 26, to: 35 },
];
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000);
const middle = (n: number[]) => [...n].sort((a, b) => a - b)[Math.floor(n.length / 2)];

export type Repeat = { name: string; every: string; cents: number; category: string; latest: { date: string; cents: number }[] };

/** Payments and pay that arrive on a steady rhythm, at a steady amount, and are still going. */
export function repeating(rows: Transaction[], today: string): Repeat[] {
    const groups = new Map<string, Transaction[]>();
    for (const t of rows) {
        if (t.category === TRANSFER || !t.amountCents) continue;
        const key = `${t.amountCents > 0}|${merchantOf(t.description)}`;
        groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    return [...groups.values()]
        .flatMap((all) => {
            const g = [...all].sort((a, b) => a.date.localeCompare(b.date));
            const gaps = g.slice(1).map((t, i) => days(g[i].date, t.date));
            const cents = middle(g.map((t) => t.amountCents));
            const rhythm = RHYTHMS.find((r) => gaps.length && gaps.every((d) => d >= r.from && d <= r.to));
            const last = g.at(-1)!;
            const steady = g.every((t) => Math.abs(t.amountCents - cents) <= Math.abs(cents) * 0.2);
            // Twice could be chance, so then the amounts must match exactly.
            const enough = g.length > 2 || g.every((t) => t.amountCents === cents);
            if (!rhythm || !steady || !enough || days(last.date, today) > rhythm.to + 7) return [];
            return [{ name: merchantOf(last.description), every: rhythm.name, cents, category: last.category, latest: g.slice(-6).map((t) => ({ date: t.date, cents: t.amountCents })) }];
        })
        .sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
}

/** What the app can work out by itself, so the AI starts out knowing it. */
export function facts(accounts: Account[], all: Transaction[], currency: string, today: string): string {
    const mine = accounts.filter((a) => !a.hidden && a.currency === currency);
    const ids = new Set(mine.map((a) => a.id));
    const rows = all.filter((t) => ids.has(t.accountId));
    const money = (cents: number) => (cents / 100).toFixed(2);
    const lines = mine.map((a) => {
        const dates = rows.filter((t) => t.accountId === a.id).map((t) => t.date).sort();
        return `- ${a.institution} ${a.name}: ${a.kind === "bank" ? "bank account" : isLoan(a) ? "credit line or loan" : "card for purchases"}, balance ${
            a.balanceCents === null ? "unknown" : money(a.balanceCents)
        }, ${dates.length ? `transactions from ${dates[0]} to ${dates.at(-1)}` : "no transactions available"}`;
    });
    const from = addDays(today, -89);
    const flows = moneyFlow(rows.filter((t) => t.date >= from && t.date <= today), mine)
        .sort((a, b) => b.cents - a.cents)
        .slice(0, 15)
        .map((l) => `- ${l.from.name} -> ${l.to.name}: ${money(l.cents)}`);
    const repeats = repeating(rows, today)
        .slice(0, 30)
        .map((r) => {
            const varies = r.latest.some((l) => l.cents !== r.cents);
            const latest = r.latest.map((l) => (varies ? `${money(l.cents)} on ${l.date}` : l.date));
            return `- ${r.name}: ${varies ? "about " : ""}${money(r.cents)} ${r.every}, ${
                r.category === INCOME ? "income" : `tag ${r.category}`
            }, latest ${latest.join(", ")}`;
        });
    return `Accounts. Anything before an account's first date is missing, not zero:
${lines.join("\n") || "- none"}

How money moved in the last 90 days, from ${from} to ${today}:
${flows.join("\n") || "- nothing"}

Repeating payments and pay (negative is money out):
${repeats.join("\n") || "- none found"}`;
}
