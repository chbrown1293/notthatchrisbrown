"use client";

import { applyTags, lookUpMerchant, suggestTags } from "@/app/finance/actions";
import { formatCents, merchantOf, UNCATEGORIZED, type Account, type Transaction } from "@/lib/finance/core";
import { ruleEffect, type Suggestion } from "@/lib/finance/suggest";
import { Search, Sparkles } from "lucide-react";
import { useState, useTransition } from "react";
import { button, card, field, quiet } from "./ui";

type Row = Suggestion & {
    on: boolean;
    isNew?: boolean;
    looking?: boolean;
    lookedUp?: string;
};

const NEW = " new"; // tags are trimmed, so none can start with a space

/** The weekday often jogs the memory. */
const dayOf = (iso: string) =>
    new Date(iso + "T00:00:00Z").toLocaleDateString("en-CA", {
        timeZone: "UTC",
        weekday: "short",
        year: "numeric",
        month: "short",
        day: "numeric",
    });

export function SuggestTags({
    all,
    tags,
    accounts,
    currency,
    canSearch,
}: {
    all: Transaction[];
    tags: string[];
    accounts: Account[];
    currency: string;
    canSearch: boolean;
}) {
    const [rows, setRows] = useState<Row[] | null>(null);
    const [note, setNote] = useState("");
    const [busy, start] = useTransition();
    const waiting = all.filter((t) => t.category === UNCATEGORIZED).length;
    if (!waiting && !note) return null;

    const change = (i: number, c: Partial<Row>) =>
        setRows((old) => old!.map((r, j) => (j === i ? { ...r, ...c } : r)));
    const picked = rows?.filter((r) => r.on && r.tag?.trim()) ?? [];
    // A tag typed on one row can be picked on the others.
    const typed = [...new Set(rows?.filter((r) => r.isNew).map((r) => r.tag!.trim()))].filter(
        (t) => t && !tags.includes(t),
    );
    const short = picked.some((r) => r.match.trim().length < 3);

    const names = new Map(accounts.map((a) => [a.id, a.name]));

    const suggest = () =>
        start(async () => {
            setNote("");
            const r = await suggestTags().catch(() => null);
            if (r?.suggestions) setRows(r.suggestions.map((s) => ({ ...s, on: s.sure && !!s.tag })));
            else setNote(r?.message ?? "That didn't work. Try again.");
        });
    async function lookUp(merchant: string) {
        const update = (c: (r: Row) => Partial<Row>) =>
            setRows((old) => old && old.map((r) => (r.merchant === merchant ? { ...r, ...c(r) } : r)));
        update(() => ({ looking: true }));
        const r = await lookUpMerchant(merchant).catch(() => null);
        const s = r?.suggestion;
        update((row) => {
            if (!s) return { looking: false, lookedUp: r?.message ?? "The search didn't work. Try again." };
            const lookedUp = `${s.reason}${s.source ? ` (${s.source})` : ""}`;
            // Keep a tag you've already chosen.
            const fill = s.tag && !row.isNew && (!row.tag || !row.on);
            return {
                looking: false,
                lookedUp,
                ...(fill && { tag: s.tag, match: s.match, sure: s.sure, reason: "", on: s.sure }),
            };
        });
    }
    const looking = rows?.some((r) => r.looking);
    const apply = () =>
        start(async () => {
            const r = await applyTags(picked.map((p) => ({ pattern: p.match, tag: p.tag! }))).catch(
                () => null,
            );
            setNote(r?.message ?? "Couldn't save. Try again.");
            if (r?.ok) setRows(null);
        });

    return (
        <section className={card} aria-busy={busy}>
            <div className="flex flex-wrap items-center gap-3">
                <h2 className="mr-auto font-bold">
                    {rows ? "Suggested tags" : `${waiting} uncategorized transaction${waiting === 1 ? "" : "s"}`}
                </h2>
                {!rows && !!waiting && (
                    <button className={quiet} disabled={busy} onClick={suggest}>
                        <Sparkles size={16} /> {busy ? "Looking…" : "Suggest tags with AI"}
                    </button>
                )}
            </div>
            {note && (
                <p role="status" className="mt-2 text-sm text-slate-300">
                    {note}
                </p>
            )}
            {rows && (
                <>
                    <p className="mt-1 mb-3 text-sm text-slate-400">
                        Nothing changes until you press Apply. Ticked tags also apply to future
                        transactions containing the text shown, and you can remove them in Settings.
                        {canSearch && " Searching the web costs 1 to 2 cents and sends only the bank's description."}
                    </p>
                    <ul className="divide-y divide-white/5 text-sm">
                        {rows.map((r, i) => {
                            const { tagged, moved } = ruleEffect(all, r.match, r.tag);
                            const each = all.filter(
                                (t) => t.category === UNCATEGORIZED && merchantOf(t.description) === r.merchant,
                            );
                            return (
                                <li
                                    key={r.merchant}
                                    className="grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-2 py-3 md:grid-cols-[auto_1fr_11rem_13rem]"
                                >
                                    <input
                                        type="checkbox"
                                        className="size-5 accent-lime-400"
                                        aria-label={`Apply to ${r.merchant}`}
                                        checked={r.on && !!r.tag?.trim()}
                                        disabled={busy || !r.tag?.trim()}
                                        onChange={(e) => change(i, { on: e.target.checked })}
                                    />
                                    <span className="min-w-0">
                                        <span className="break-words">{r.example}</span>
                                        <span className="block text-xs text-slate-400">
                                            {r.count > 1 && `${r.count} times, total `}
                                            {formatCents(r.amountCents, currency)}
                                            {r.tag !== null
                                                ? `${r.sure ? "" : " · Check this one"}${r.reason && ` · ${r.reason}`}`
                                                : " · The AI couldn't tell. Pick a tag if you know."}
                                        </span>
                                        {r.lookedUp && (
                                            <span role="status" className="mt-2 block text-xs break-words text-slate-200">
                                                From the web: {r.lookedUp}
                                            </span>
                                        )}
                                        {canSearch && (
                                            <button
                                                className="mt-2 inline-flex cursor-pointer items-center gap-1 py-1 text-xs text-lime-300 underline disabled:cursor-not-allowed disabled:opacity-60"
                                                aria-label={`Search the web for ${r.merchant}`}
                                                disabled={busy || r.looking}
                                                onClick={() => lookUp(r.merchant)}
                                            >
                                                <Search size={12} />
                                                {r.looking ? "Searching…" : r.lookedUp ? "Search again" : "Search the web"}
                                            </button>
                                        )}
                                        <details open={each.length <= 5} className="mt-2 text-xs text-slate-300">
                                            <summary className="cursor-pointer text-slate-400">
                                                {each.length} transaction{each.length === 1 ? "" : "s"}
                                            </summary>
                                            <ul className="mt-1 max-h-60 space-y-2 overflow-y-auto">
                                                {each.map((t) => (
                                                    <li key={t.id} className="flex justify-between gap-3">
                                                        <span className="min-w-0">
                                                            {dayOf(t.date)}
                                                            <span className="block break-words text-slate-400">
                                                                {t.description !== r.example && `${t.description} · `}
                                                                {names.get(t.accountId)}
                                                            </span>
                                                        </span>
                                                        <span className="whitespace-nowrap tabular-nums">
                                                            {formatCents(t.amountCents, currency)}
                                                        </span>
                                                    </li>
                                                ))}
                                            </ul>
                                        </details>
                                    </span>
                                    <span className="col-start-2 md:col-start-auto">
                                        <select
                                            aria-label={`Tag for ${r.merchant}`}
                                            className={`${field} w-full`}
                                            value={r.isNew ? NEW : (r.tag ?? "")}
                                            disabled={busy}
                                            onChange={(e) => {
                                                const { value } = e.target;
                                                const isNew = value === NEW;
                                                change(i, {
                                                    isNew,
                                                    tag: isNew ? "" : value || null,
                                                    on: !!value,
                                                });
                                            }}
                                        >
                                            <option value="">Leave uncategorized</option>
                                            {tags
                                                .filter((t) => t !== UNCATEGORIZED)
                                                .map((t) => (
                                                    <option key={t}>{t}</option>
                                                ))}
                                            {!r.isNew && typed.map((t) => <option key={t}>{t}</option>)}
                                            <option value={NEW}>New tag…</option>
                                        </select>
                                        {r.isNew && (
                                            <input
                                                autoFocus
                                                aria-label={`New tag name for ${r.merchant}`}
                                                className={`${field} mt-2 block w-full`}
                                                value={r.tag ?? ""}
                                                maxLength={40}
                                                placeholder="New tag name"
                                                disabled={busy}
                                                onChange={(e) => {
                                                    const tag = e.target.value;
                                                    // Rows already using this new name follow it.
                                                    setRows((old) =>
                                                        old!.map((o, j) => {
                                                            if (j === i) return { ...o, tag };
                                                            const follows =
                                                                !o.isNew &&
                                                                !!o.tag &&
                                                                o.tag === r.tag?.trim() &&
                                                                !tags.includes(o.tag);
                                                            return follows ? { ...o, tag: tag.trim() } : o;
                                                        }),
                                                    );
                                                }}
                                            />
                                        )}
                                    </span>
                                    <label className="col-start-2 text-xs text-slate-400 md:col-start-auto">
                                        Text to match
                                        <input
                                            className={`${field} mt-1 block w-full text-sm text-white`}
                                            value={r.match}
                                            maxLength={100}
                                            disabled={busy || !r.tag}
                                            onChange={(e) => change(i, { match: e.target.value })}
                                        />
                                        <span className={moved ? "text-orange-300" : ""}>
                                            {r.match.trim().length < 3
                                                ? "Use at least 3 characters"
                                                : `Tags ${tagged} now${moved ? `, and changes ${moved} already tagged` : ""}`}
                                        </span>
                                    </label>
                                </li>
                            );
                        })}
                    </ul>
                    <div className="mt-4 flex flex-wrap gap-2">
                        <button
                            className={button}
                            disabled={busy || looking || !picked.length || short}
                            onClick={apply}
                        >
                            {busy ? "Saving…" : `Apply ${picked.length}`}
                        </button>
                        <button className={quiet} disabled={busy} onClick={() => setRows(null)}>
                            Cancel
                        </button>
                    </div>
                </>
            )}
        </section>
    );
}
