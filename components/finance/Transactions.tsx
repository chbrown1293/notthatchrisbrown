"use client";

import { setTag } from "@/app/finance/actions";
import {
    formatCents,
    patternFor,
    type Account,
    type Transaction,
} from "@/lib/finance/core";
import { useState, useTransition } from "react";
import { button, card, field, quiet } from "./ui";

const PAGE = 100;
const NEW = " new"; // tags are trimmed, so none can start with a space

export function Transactions({
    rows,
    all,
    tags,
    accounts,
    currency,
}: {
    rows: Transaction[];
    all: Transaction[];
    tags: string[];
    accounts: Account[];
    currency: string;
}) {
    const [limit, setLimit] = useState(PAGE);
    const [busy, start] = useTransition();
    const [error, setError] = useState("");
    // The tag being chosen; nothing is saved until you confirm it.
    const [draft, setDraft] = useState<{
        id: number;
        tag: string;
        isNew: boolean;
        pattern: string;
    } | null>(null);
    const wanted = draft?.pattern.trim().toUpperCase() ?? "";
    const matches =
        wanted.length < 3
            ? 0
            : all.filter((t) => t.description.toUpperCase().includes(wanted)).length;
    const names = new Map(accounts.map((a) => [a.id, a.name]));

    const save = (pattern: string | null) =>
        draft &&
        start(async () => {
            const r = await setTag(draft.id, draft.tag, pattern);
            setError(r.ok ? "" : r.message);
            if (r.ok) setDraft(null);
        });

    return (
        <section className={card}>
            <h2 className="mb-3 font-bold">
                Transactions{" "}
                <span className="font-normal text-slate-400">({rows.length})</span>
            </h2>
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
                            aria-label={`Tag for ${t.description}`}
                            className={`${field} w-full max-sm:col-span-2`}
                            value={
                                draft?.id !== t.id
                                    ? t.category
                                    : draft.isNew
                                      ? NEW
                                      : draft.tag
                            }
                            disabled={busy}
                            onChange={(e) => {
                                const isNew = e.target.value === NEW;
                                setError("");
                                setDraft({
                                    id: t.id,
                                    tag: isNew ? "" : e.target.value,
                                    isNew,
                                    pattern: patternFor(t.description),
                                });
                            }}
                        >
                            {tags.map((c) => (
                                <option key={c}>{c}</option>
                            ))}
                            <option value={NEW}>New tag…</option>
                        </select>
                        {draft?.id === t.id && (
                            <form
                                className="col-span-full space-y-3 rounded-xl border border-lime-400/30 p-3 sm:order-last"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    save(draft.pattern);
                                }}
                            >
                                {draft.isNew && (
                                    <label className="block">
                                        New tag name
                                        <input
                                            autoFocus
                                            className={`${field} mt-1 block w-full`}
                                            value={draft.tag}
                                            maxLength={40}
                                            placeholder="Web dev"
                                            onChange={(e) =>
                                                setDraft({ ...draft, tag: e.target.value })
                                            }
                                        />
                                    </label>
                                )}
                                <label className="block">
                                    Tag everything containing
                                    <input
                                        className={`${field} mt-1 block w-full`}
                                        value={draft.pattern}
                                        maxLength={100}
                                        onChange={(e) =>
                                            setDraft({ ...draft, pattern: e.target.value })
                                        }
                                    />
                                </label>
                                <p role="status" className="text-xs text-slate-400">
                                    {wanted.length < 3
                                        ? "Use at least 3 characters."
                                        : `Matches ${matches} transaction${matches === 1 ? "" : "s"} so far, plus future ones.`}
                                </p>
                                {error && (
                                    <p role="alert" className="text-orange-300">
                                        {error}
                                    </p>
                                )}
                                <div className="flex flex-wrap gap-2">
                                    <button
                                        className={button}
                                        disabled={busy || !draft.tag.trim() || !matches}
                                    >
                                        Tag all
                                    </button>
                                    <button
                                        type="button"
                                        className={quiet}
                                        disabled={busy || !draft.tag.trim()}
                                        onClick={() => save(null)}
                                    >
                                        Just this one
                                    </button>
                                    <button
                                        type="button"
                                        className={quiet}
                                        disabled={busy}
                                        onClick={() => setDraft(null)}
                                    >
                                        Cancel
                                    </button>
                                </div>
                            </form>
                        )}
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
