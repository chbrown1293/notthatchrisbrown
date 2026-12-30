"use client";

import { formatCents } from "@/lib/finance/core";
import { useState } from "react";
import { card, INCOME_COLOR, SPENDING_COLOR } from "./ui";

export type MonthTotals = {
    name: string; // YYYY-MM
    income: number;
    spending: number;
    net: number;
};

const monthLabel = (m: string, long = false) =>
    new Date(m + "-01T00:00:00Z").toLocaleDateString("en-CA", {
        month: long ? "long" : "short",
        year: long ? "numeric" : undefined,
        timeZone: "UTC",
    });

/** Rounds up to 1, 2 or 5 × a power of ten so axis labels are clean. */
function niceMax(v: number) {
    const p = 10 ** Math.floor(Math.log10(Math.max(v, 1)));
    return [1, 2, 5, 10].find((n) => n * p >= v)! * p;
}

export function MonthlyChart({
    months,
    selected,
    currency,
    onPick,
}: {
    months: MonthTotals[];
    /** Whether a month is inside the dates the page is showing. */
    selected: (month: string) => boolean;
    currency: string;
    onPick: (month: string) => void;
}) {
    const [active, setActive] = useState<string | null>(null);
    const max = niceMax(
        Math.max(10000, ...months.flatMap((m) => [m.income, m.spending])),
    );
    const shown = months.find((m) => m.name === active);
    const bar = (value: number, color: string) => (
        <span
            className="block w-full max-w-6 rounded-t"
            style={{
                height: `${(Math.max(value, 0) / max) * 100}%`,
                background: color,
            }}
        />
    );
    return (
        <section className={card}>
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-bold">Income and spending by month</h2>
                <div className="flex gap-4 text-xs text-slate-300">
                    {[
                        ["Income", INCOME_COLOR],
                        ["Spending", SPENDING_COLOR],
                    ].map(([label, color]) => (
                        <span key={label} className="flex items-center gap-1.5">
                            <span
                                className="size-2.5 rounded-sm"
                                style={{ background: color }}
                            />
                            {label}
                        </span>
                    ))}
                </div>
            </div>
            <p className="mb-3 min-h-5 text-sm text-slate-300" aria-live="polite">
                {shown ? (
                    <>
                        <strong className="text-white">
                            {monthLabel(shown.name, true)}
                        </strong>
                        : {formatCents(shown.income, currency)} in,{" "}
                        {formatCents(shown.spending, currency)} out,{" "}
                        {formatCents(shown.net, currency)} net
                    </>
                ) : (
                    "Select a month to see it in the rest of the page."
                )}
            </p>
            <div className="flex h-56 gap-2">
                <div className="flex flex-col justify-between pb-6 text-right text-xs text-slate-400 tabular-nums">
                    {[1, 0.5, 0].map((f) => (
                        <span key={f} className="first:-translate-y-1/2 last:translate-y-1/2">
                            {formatCents(max * f, currency, true)}
                        </span>
                    ))}
                </div>
                <div className="relative flex-1 overflow-x-auto">
                    <div
                        className="relative flex h-full"
                        style={{ minWidth: months.length * 28 }}
                    >
                        <div className="pointer-events-none absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between">
                            {[1, 0.5, 0].map((f) => (
                                <span key={f} className="border-t border-white/10" />
                            ))}
                        </div>
                        {months.map((m) => (
                            <button
                                key={m.name}
                                aria-pressed={selected(m.name)}
                                className={`relative flex min-w-0 flex-1 cursor-pointer flex-col rounded hover:bg-white/5 ${selected(m.name) ? "bg-white/5" : "opacity-50"}`}
                                aria-label={`${monthLabel(m.name, true)}: income ${formatCents(m.income, currency)}, spending ${formatCents(m.spending, currency)}`}
                                onClick={() => onPick(m.name)}
                                onPointerEnter={() => setActive(m.name)}
                                onPointerLeave={() => setActive(null)}
                                onFocus={() => setActive(m.name)}
                                onBlur={() => setActive(null)}
                            >
                                <span className="flex min-h-0 w-full flex-1 items-end justify-center gap-0.5 px-1">
                                    {bar(m.income, INCOME_COLOR)}
                                    {bar(m.spending, SPENDING_COLOR)}
                                </span>
                                <span className="h-6 pt-1.5 text-xs text-slate-400">
                                    {monthLabel(m.name)}
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        </section>
    );
}

export function RankedBars({
    title,
    rows,
    currency,
    selected,
    onPick,
}: {
    title: string;
    rows: { name: string; spending: number; count: number }[];
    currency: string;
    selected?: string;
    onPick: (name: string) => void;
}) {
    const max = Math.max(1, ...rows.map((r) => r.spending));
    return (
        <section className={card}>
            <h2 className="mb-3 font-bold">{title}</h2>
            {!rows.length && (
                <p className="text-sm text-slate-400">No spending in this view.</p>
            )}
            <ul className="space-y-1">
                {rows.map((r) => (
                    <li key={r.name}>
                        <button
                            aria-pressed={selected === r.name}
                            title={`${r.count} transaction${r.count === 1 ? "" : "s"}`}
                            onClick={() => onPick(r.name)}
                            className={`w-full cursor-pointer rounded-lg px-2 py-1.5 text-left hover:bg-white/5 ${selected === r.name ? "bg-white/10" : ""} ${selected && selected !== r.name ? "opacity-50" : ""}`}
                        >
                            <span className="mb-1 flex justify-between gap-3 text-sm">
                                <span className="truncate">{r.name}</span>
                                <span className="tabular-nums">
                                    {formatCents(r.spending, currency)}
                                </span>
                            </span>
                            <span
                                className="block h-2 rounded-r"
                                style={{
                                    width: `${(r.spending / max) * 100}%`,
                                    background: SPENDING_COLOR,
                                }}
                            />
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}
