"use client";

import { setCategory } from "@/app/finance/actions";
import {
    CATEGORIES,
    formatCents,
    merchantOf,
    type Account,
    type Transaction,
} from "@/lib/finance/core";
import { useState, useTransition } from "react";
import { button, card, field, quiet } from "./ui";

const PAGE = 100;

export function Transactions({
    rows,
    accounts,
    currency,
}: {
    rows: Transaction[];
    accounts: Account[];
    currency: string;
}) {
    const [limit, setLimit] = useState(PAGE);
    const [busy, start] = useTransition();
    const [error, setError] = useState("");
    const [offer, setOffer] = useState<{
        id: number;
        category: string;
        pattern: string;
    } | null>(null);
    const names = new Map(accounts.map((a) => [a.id, a.name]));

    const save = (id: number, category: string, pattern: string | null) =>
        start(async () => {
            const r = await setCategory(id, category, pattern);
            setError(r.ok ? "" : r.message);
            if (!r.ok) return;
            const t = rows.find((x) => x.id === id);
            setOffer(
                pattern === null && t
                    ? { id, category, pattern: merchantOf(t.description) }
                    : null,
            );
        });

    return (
        <section className={card}>
            <h2 className="mb-3 font-bold">
                Transactions{" "}
                <span className="font-normal text-slate-400">({rows.length})</span>
            </h2>
            {error && (
                <p role="alert" className="mb-3 text-sm text-orange-300">
                    {error}
                </p>
            )}
            {offer && (
                <form
                    className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-lime-400/30 p-3 text-sm"
                    onSubmit={(e) => {
                        e.preventDefault();
                        save(offer.id, offer.category, offer.pattern);
                    }}
                >
                    <label className="flex flex-wrap items-center gap-2">
                        Always use “{offer.category}” when the description contains
                        <input
                            className={field}
                            value={offer.pattern}
                            minLength={3}
                            maxLength={100}
                            required
                            onChange={(e) =>
                                setOffer({ ...offer, pattern: e.target.value })
                            }
                        />
                    </label>
                    <button className={button} disabled={busy}>
                        Always
                    </button>
                    <button
                        type="button"
                        className={quiet}
                        onClick={() => setOffer(null)}
                    >
                        Just this one
                    </button>
                </form>
            )}
            <ul className="divide-y divide-white/5 text-sm">
                {rows.slice(0, limit).map((t) => (
                    <li
                        key={t.id}
                        className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 py-2 sm:grid-cols-[1fr_11rem_7rem]"
                    >
                        <span className="min-w-0">
                            <span className="break-words">{t.description}</span>
                            <span className="block text-xs text-slate-400">
                                {t.date} · {names.get(t.accountId)}
                            </span>
                        </span>
                        <span className="text-right whitespace-nowrap tabular-nums sm:order-last">
                            {t.amountCents > 0 && "+"}
                            {formatCents(t.amountCents, currency)}
                        </span>
                        <select
                            aria-label={`Category for ${t.description}`}
                            className={`${field} w-full max-sm:col-span-2`}
                            value={t.category}
                            disabled={busy}
                            onChange={(e) => save(t.id, e.target.value, null)}
                        >
                            {CATEGORIES.map((c) => (
                                <option key={c}>{c}</option>
                            ))}
                        </select>
                    </li>
                ))}
            </ul>
            {!rows.length && (
                <p className="py-6 text-center text-sm text-slate-400">
                    Nothing matches these filters.
                </p>
            )}
            {rows.length > limit && (
                <button
                    className={`${quiet} mt-4`}
                    onClick={() => setLimit(limit + PAGE)}
                >
                    Show more
                </button>
            )}
        </section>
    );
}
