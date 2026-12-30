"use client";

import { saveManualHolding } from "@/app/finance/actions";
import { formatCents } from "@/lib/finance/core";
import type { Investments as Data, ManualHolding, Money } from "@/lib/finance/investments";
import { RefreshCw } from "lucide-react";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { LocalTime } from "./LocalTime";
import { button, card, DEBT_COLOR, field, INCOME_COLOR, quiet } from "./ui";
import { VegaChart } from "./VegaChart";

type Reply = { configured: boolean; manual: ManualHolding | null; data: Data | null };

const amount = (m: Money | null) => (m ? `${formatCents(m.cents, m.currency)} ${m.currency}` : "Not available");
const signed = (cents: number, currency: string) =>
    `${cents > 0 ? "+" : ""}${formatCents(cents, currency)}`;
const number = (n: number | null, least = 0) =>
    n === null
        ? "–"
        : n.toLocaleString("en-CA", { minimumFractionDigits: least, maximumFractionDigits: 4 });
const price = (n: number | null) => number(n, 2);
const words = (s: string) => s.toLowerCase().replaceAll("_", " ");

const HISTORY = {
    mark: { type: "line", color: INCOME_COLOR },
    encoding: {
        x: { field: "date", type: "temporal", title: null },
        y: { field: "value", type: "quantitative", title: null, scale: { zero: false }, axis: { format: "$,.0f" } },
        tooltip: [
            { field: "date", type: "temporal", title: "Date", format: "%b %-d, %Y" },
            { field: "value", type: "quantitative", title: "Value", format: "$,.2f" },
        ],
    },
};
const HISTORY_COLUMNS = ["date", "value"];

export function Investments() {
    const [reply, setReply] = useState<Reply | null>(null);
    const [error, setError] = useState("");
    const [loads, setLoads] = useState(0);
    const [loading, setLoading] = useState(true);
    const reload = () => {
        setLoading(true);
        setLoads((n) => n + 1);
    };

    useEffect(() => {
        const abort = new AbortController();
        fetch("/api/finance/investments", { signal: abort.signal })
            .then(async (r) => {
                if (!r.ok)
                    throw new Error(
                        r.status === 401 ? "Sign in again to see this." : "Investments couldn't be loaded.",
                    );
                setReply(await r.json());
                setError("");
                setLoading(false);
            })
            .catch((e) => {
                if (abort.signal.aborted) return;
                // Whatever loaded earlier stays on screen under the error.
                setError(e instanceof Error ? e.message : "Investments couldn't be loaded.");
                setLoading(false);
            });
        return () => abort.abort();
    }, [loads]);

    const data = reply?.data;
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-slate-400" role="status">
                    {loading && !data
                        ? "Loading your investments…"
                        : data && (
                              <>
                                  Retrieved <LocalTime at={data.retrievedAt} /> · Prices can be delayed
                              </>
                          )}
                </p>
                <button className={quiet} disabled={loading} onClick={reload}>
                    <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
                    {loading ? "Loading…" : "Refresh"}
                </button>
            </div>

            {error && (
                <p role="alert" className="rounded-xl border border-orange-400/50 p-3 text-sm text-orange-200">
                    {error}
                </p>
            )}
            {reply && !reply.configured && (
                <section className={`${card} text-sm`}>
                    <h2 className="mb-2 font-bold">Connect SnapTrade</h2>
                    <p>
                        Add <code>SNAPTRADE_CLIENT_ID</code> and <code>SNAPTRADE_CONSUMER_KEY</code> to
                        your settings, then restart the site.
                    </p>
                </section>
            )}
            {!!data?.problems.length && (
                <div role="alert" className="rounded-xl border border-orange-400/50 p-3 text-sm text-orange-200">
                    <p className="font-bold">Some figures may be missing or out of date.</p>
                    <ul className="list-inside list-disc">
                        {data.problems.map((p) => (
                            <li key={p}>{p}</li>
                        ))}
                    </ul>
                </div>
            )}

            {data && <Portfolio data={data} />}
            {reply && <Manual key={JSON.stringify(reply.manual)} saved={reply.manual} onSaved={reload} />}
        </div>
    );
}

function Portfolio({ data }: { data: Data }) {
    return (
        <>
            {data.totals.map((t) => (
                <dl key={t.currency} className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                    {[
                        ...(t.valueCents === null
                            ? []
                            : [[`Portfolio value (${t.currency})`, formatCents(t.valueCents, t.currency)]]),
                        [`Cash (${t.currency})`, formatCents(t.cashCents, t.currency)],
                        [`Gain or loss (${t.currency})`, signed(t.gainCents, t.currency)],
                    ].map(([label, value]) => (
                        <div key={label} className={card}>
                            <dt className="text-sm text-slate-400">{label}</dt>
                            <dd className="text-xl font-semibold sm:text-2xl">{value}</dd>
                        </div>
                    ))}
                </dl>
            ))}
            <p className="text-xs text-slate-400">
                Portfolio value is each account&apos;s total, cash included, in that account&apos;s own
                currency. Cash and gains are grouped by the currency they&apos;re held in. Gain or loss
                covers what you hold now, not past sales or dividends.
            </p>

            <History data={data} />

            <section className={card}>
                <h2 className="mb-3 font-bold">Holdings</h2>
                {data.holdings.length ? (
                    <Table head={["Holding", "Value", "Gain or loss", "Share", "Shares", "Average cost", "Price"]}>
                        {data.holdings.map((h) => (
                            <tr key={h.id}>
                                <td className="py-2 pr-3 text-left">
                                    <span className="font-semibold">{h.symbol}</span>{" "}
                                    <span className="text-xs text-slate-400">{h.currency}</span>
                                    <span className="block max-w-32 truncate sm:max-w-56 text-xs text-slate-400">
                                        {[h.account, h.name, h.isCash && "counted as cash"].filter(Boolean).join(" · ")}
                                    </span>
                                </td>
                                <td className="px-3">
                                    {h.valueCents === null || !h.currency ? "–" : formatCents(h.valueCents, h.currency)}
                                </td>
                                <td className="px-3">
                                    {h.gainCents === null || !h.currency ? "–" : signed(h.gainCents, h.currency)}
                                </td>
                                <td className="px-3">
                                    {h.share === null ? (
                                        "–"
                                    ) : (
                                        <>
                                            {(h.share * 100).toFixed(1)}%
                                            <span className="mt-1 block h-1.5 w-16 rounded bg-white/10" aria-hidden>
                                                <span
                                                    className="block h-full rounded"
                                                    style={{ width: `${h.share * 100}%`, background: DEBT_COLOR }}
                                                />
                                            </span>
                                        </>
                                    )}
                                </td>
                                <td className="px-3">{number(h.units)}</td>
                                <td className="px-3">{price(h.cost)}</td>
                                <td className="px-3">
                                    {price(h.price)}
                                    {h.priceDate && (
                                        <span className="block text-xs text-slate-400">typed {h.priceDate}</span>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </Table>
                ) : (
                    <p className="text-sm text-slate-400">No holdings to show.</p>
                )}
                <p className="mt-2 text-xs text-slate-400">
                    Share is out of your holdings in the same currency.
                </p>
            </section>

            <section className={card}>
                <h2 className="mb-3 font-bold">Accounts</h2>
                {!data.accounts.length && <p className="text-sm text-slate-400">No accounts found.</p>}
                <ul className="divide-y divide-white/5 text-sm">
                    {data.accounts.map((a) => {
                        const whole = data.totals.find((t) => t.currency === a.value?.currency)?.valueCents;
                        return (
                            <li key={a.id} className="flex justify-between gap-3 py-2">
                                <span>
                                    {a.name}
                                    <span className="block text-xs text-slate-400">
                                        {[a.institution, a.type, a.suffix && `ends in ${a.suffix}`]
                                            .filter(Boolean)
                                            .join(" · ")}
                                        {a.asOf && (
                                            <>
                                                {" · as of "}
                                                <LocalTime at={a.asOf} />
                                            </>
                                        )}
                                    </span>
                                </span>
                                <span className="text-right tabular-nums">
                                    {amount(a.value)}
                                    <span className="block text-xs text-slate-400">
                                        {a.investment && a.value && whole
                                            ? `${((a.value.cents / whole) * 100).toFixed(1)}% of ${a.value.currency}`
                                            : ""}
                                    </span>
                                </span>
                            </li>
                        );
                    })}
                </ul>
            </section>

            <section className={card}>
                <h2 className="mb-3 font-bold">Orders in the last 30 days</h2>
                {data.orders.length ? (
                    <Table head={["Order", "Shares", "Price", "Status"]}>
                        {data.orders.map((o) => (
                            <tr key={o.id}>
                                <td className="py-2 pr-3 text-left">
                                    <span className="capitalize">{words(o.action)}</span> {o.symbol}
                                    <span className="block text-xs text-slate-400">
                                        {o.date && <LocalTime at={o.date} />} · {o.account}
                                    </span>
                                </td>
                                <td className="px-3">{number(o.units)}</td>
                                <td className="px-3">
                                    {price(o.price)} {o.price !== null && o.currency}
                                </td>
                                <td className="pl-3 capitalize">{words(o.status)}</td>
                            </tr>
                        ))}
                    </Table>
                ) : (
                    <p className="text-sm text-slate-400">No orders to show.</p>
                )}
            </section>

            <section className={card}>
                <h2 className="mb-3 font-bold">Account activity</h2>
                {data.activity.length ? (
                    <div className="max-h-96 overflow-y-auto">
                        <Table head={["Activity", "Shares", "Amount"]}>
                            {data.activity.map((a) => (
                                <tr key={a.id}>
                                    <td className="py-2 pr-3 text-left">
                                        <span className="capitalize">{words(a.type)}</span> {a.symbol}
                                        <span className="block text-xs text-slate-400">
                                            {a.date} · {a.account}
                                        </span>
                                    </td>
                                    <td className="px-3">{number(a.units)}</td>
                                    <td className="pl-3">{amount(a.amount)}</td>
                                </tr>
                            ))}
                        </Table>
                    </div>
                ) : (
                    <p className="text-sm text-slate-400">No activity to show.</p>
                )}
                <p className="mt-2 text-xs text-slate-400">
                    The latest 100 for each account. This can run a day behind.
                </p>
            </section>
        </>
    );
}

function History({ data }: { data: Data }) {
    const [picked, setPicked] = useState("");
    const shown = data.history.find((h) => h.id === picked) ?? data.history[0];
    const missing = data.accounts
        .filter((a) => a.investment && !data.history.some((h) => h.id === a.id))
        .map((a) => a.name);
    return (
        <section className={card}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold">Value over time{shown && ` (${shown.currency})`}</h2>
                {data.history.length > 1 && (
                    <select
                        aria-label="Account for value over time"
                        className={field}
                        value={shown?.id}
                        onChange={(e) => setPicked(e.target.value)}
                    >
                        {data.history.map((h) => (
                            <option key={h.id} value={h.id}>
                                {h.name}
                                {h.id.startsWith("all-") && data.accounts.length > 1 && ` (${h.currency})`}
                            </option>
                        ))}
                    </select>
                )}
            </div>
            {shown ? (
                <>
                    <VegaChart title="Value over time" spec={HISTORY} rows={shown.rows} columns={HISTORY_COLUMNS} />
                    <p className="text-xs text-slate-400">
                        An estimate that includes deposits and withdrawals, so it isn&apos;t the same as
                        your return.
                        {data.history.some((h) => h.id === "qtrade") &&
                            " Qtrade uses the shares you hold now and past prices from Yahoo Finance."}
                        {!!missing.length && ` No history for ${missing.join(", ")}, so it's left out.`}
                    </p>
                    <details className="mt-3 text-sm">
                        <summary className="cursor-pointer text-slate-300">Show the numbers</summary>
                        <div className="max-h-72 overflow-y-auto">
                            <Table head={["Date", "Value"]}>
                                {[...shown.rows].reverse().map((r) => (
                                    <tr key={r.date}>
                                        <td className="py-1 text-left">{r.date}</td>
                                        <td>{formatCents(Math.round(r.value * 100), shown.currency)}</td>
                                    </tr>
                                ))}
                            </Table>
                        </div>
                    </details>
                </>
            ) : (
                <p className="text-sm text-slate-400">
                    {data.historyOff ? (
                        <>
                            No history available. It needs the free balance history add-on, which you can
                            turn on in{" "}
                            <a
                                className="underline"
                                href="https://dashboard.snaptrade.com/add-ons"
                                target="_blank"
                                rel="noreferrer"
                            >
                                SnapTrade
                            </a>
                            .
                        </>
                    ) : (
                        "No history yet."
                    )}
                </p>
            )}
        </section>
    );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-right text-sm tabular-nums">
                <thead>
                    <tr className="text-xs text-slate-400">
                        {head.map((h, i) => (
                            <th
                                key={h}
                                scope="col"
                                className={`py-1 font-normal ${i ? "pl-3" : "text-left"} ${i && i < head.length - 1 ? "pr-3" : ""}`}
                            >
                                {h}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody className="divide-y divide-white/5">{children}</tbody>
            </table>
        </div>
    );
}

function Manual({ saved, onSaved }: { saved: ManualHolding | null; onSaved: () => void }) {
    const [note, setNote] = useState("");
    const [saving, start] = useTransition();
    const save = (input: Record<string, unknown> | null) =>
        start(async () => {
            const r = await saveManualHolding(input);
            setNote(r.message);
            if (r.ok) onSaved();
        });
    return (
        <section className={card}>
            <h2 className="font-bold">Qtrade holding</h2>
            <p className="mb-3 text-sm text-slate-400">
                Qtrade isn&apos;t connected, so type in the stock you hold there. Update it if you buy or sell.
            </p>
            <form
                className="flex flex-wrap items-end gap-3 text-sm"
                onSubmit={(e) => {
                    e.preventDefault();
                    save(Object.fromEntries(new FormData(e.currentTarget)));
                }}
            >
                <label>
                    Ticker
                    <input name="symbol" required maxLength={15} placeholder="SHOP.TO" defaultValue={saved?.symbol} className={`${field} mt-1 block w-32`} />
                </label>
                <label>
                    Shares
                    <input name="units" required type="number" min="0" step="any" defaultValue={saved?.units} className={`${field} mt-1 block w-28`} />
                </label>
                <label>
                    Average cost per share
                    <input name="cost" required type="number" min="0" step="any" defaultValue={saved?.cost} className={`${field} mt-1 block w-36`} />
                </label>
                <label>
                    Currency
                    <select name="currency" defaultValue={saved?.currency ?? "CAD"} className={`${field} mt-1 block`}>
                        <option>CAD</option>
                        <option>USD</option>
                    </select>
                </label>
                <label>
                    Price today (optional)
                    <input name="price" type="number" min="0" step="any" defaultValue={saved?.price ?? undefined} className={`${field} mt-1 block w-36`} />
                </label>
                <button className={button} disabled={saving}>
                    Save
                </button>
                {saved && (
                    <button type="button" className={quiet} disabled={saving} onClick={() => save(null)}>
                        Remove
                    </button>
                )}
            </form>
            <p className="mt-2 text-xs text-slate-400">
                Toronto tickers end in .TO. The price you type is only used when a live one isn&apos;t found.
            </p>
            {note && (
                <p role="status" className="mt-2 text-sm text-slate-300">
                    {note}
                </p>
            )}
        </section>
    );
}
