"use client";

import { changeDashboard } from "@/app/finance/actions";
import type { Context } from "@/lib/finance/dashboard";
import type { SavedDashboard } from "@/lib/finance/dashboardSchema";
import { useState, useTransition } from "react";
import { Blocks } from "./Blocks";
import { card, field, quiet } from "./ui";

export function Dashboards({
    saved,
    context,
    openId,
    onOpen,
    onEdit,
}: {
    saved: SavedDashboard[];
    context: Context;
    openId: string | null;
    onOpen: (id: string | null) => void;
    /** Takes the dashboard to the chat; null starts a new one. */
    onEdit: (d: SavedDashboard | null) => void;
}) {
    const [busy, start] = useTransition();
    const [note, setNote] = useState("");
    const at = Math.max(0, saved.findIndex((d) => d.id === openId));
    const open = saved[at];
    const change = (c: Parameters<typeof changeDashboard>[1]) =>
        start(async () => {
            const r = await changeDashboard(open.id, c);
            setNote(r.message);
            if (c === "delete" && r.ok) onOpen(null);
        });

    if (!open)
        return (
            <section className={card}>
                <h2 className="mb-1 font-bold">Dashboards</h2>
                <p className="mb-4 text-sm text-slate-400">
                    Describe what you want to see in the chat, check the preview, then save it here.
                    It updates by itself with new transactions.
                </p>
                <button className={quiet} onClick={() => onEdit(null)}>
                    Make one in chat
                </button>
            </section>
        );
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
                {saved.map((d) => (
                    <button
                        key={d.id}
                        aria-current={d === open ? "page" : undefined}
                        className={`${quiet} ${d === open ? "bg-white/15 font-bold" : ""}`}
                        onClick={() => {
                            setNote("");
                            onOpen(d.id);
                        }}
                    >
                        {d.name}
                    </button>
                ))}
                <button className={quiet} onClick={() => onEdit(null)}>
                    New
                </button>
            </div>
            {note && (
                <p role="status" className="text-sm text-slate-300">
                    {note}
                </p>
            )}
            <Blocks key={open.id} blocks={open.blocks} context={context} />
            <details className="text-sm">
                <summary className="cursor-pointer text-slate-300">Change this dashboard</summary>
                <form
                    key={open.id + open.name}
                    className="mt-3 flex flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        change({ name: String(new FormData(e.currentTarget).get("name")) });
                    }}
                >
                    <button type="button" className={quiet} onClick={() => onEdit(open)}>
                        Edit in chat
                    </button>
                    <input
                        name="name"
                        aria-label="Dashboard name"
                        className={`${field} min-w-40`}
                        defaultValue={open.name}
                        maxLength={60}
                        required
                    />
                    <button className={quiet} disabled={busy}>
                        Rename
                    </button>
                    <button
                        type="button"
                        className={quiet}
                        disabled={busy || !open.before}
                        onClick={() => change("undo")}
                    >
                        Undo last edit
                    </button>
                    <button
                        type="button"
                        className={quiet}
                        disabled={busy || at === 0}
                        onClick={() => change("earlier")}
                    >
                        Move left
                    </button>
                    <button
                        type="button"
                        className={quiet}
                        disabled={busy || at === saved.length - 1}
                        onClick={() => change("later")}
                    >
                        Move right
                    </button>
                    <button
                        type="button"
                        className={quiet}
                        disabled={busy}
                        onClick={() => {
                            if (confirm(`Delete “${open.name}”? This can't be undone.`))
                                change("delete");
                        }}
                    >
                        Delete
                    </button>
                </form>
            </details>
        </div>
    );
}
