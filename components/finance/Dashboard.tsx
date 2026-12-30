"use client";

import { syncNow } from "@/app/finance/actions";
import {
    addDays,
    filterTransactions,
    formatCents,
    groupTotals,
    merchantOf,
    monthRange,
    splitNet,
    totals,
    type Account,
    type Filter,
    type Rule,
    type Transaction,
} from "@/lib/finance/core";
import type { ChatSummary } from "@/lib/finance/chats";
import type { AiConfig } from "@/lib/finance/chat";
import type { SyncStatus } from "@/lib/finance/simplefin";
import { LogOut, RefreshCw, X } from "lucide-react";
import { signOut } from "next-auth/react";
import { useMemo, useState, useTransition } from "react";
import type { DashboardDraft, SavedDashboard } from "@/lib/finance/dashboardSchema";
import { Chat } from "./Chat";
import { MonthlyChart, RankedBars } from "./Charts";
import { Dashboards } from "./Dashboards";
import { Investments } from "./Investments";
import { LocalTime } from "./LocalTime";
import { MoneyFlow } from "./MoneyFlow";
import { Settings } from "./Settings";
import { SuggestTags } from "./SuggestTags";
import { Transactions } from "./Transactions";
import { card, field, quiet } from "./ui";

const TABS = ["Overview", "Investments", "Dashboards", "Chat", "Settings"] as const;

function presets(today: string) {
    const month = today.slice(0, 7);
    const lastMonth = addDays(`${month}-01`, -1).slice(0, 7);
    return {
        "This month": { from: `${month}-01`, to: today },
        "Last month": monthRange(lastMonth),
        "Last 90 days": { from: addDays(today, -89), to: today },
        "This year": { from: `${today.slice(0, 4)}-01-01`, to: today },
        "Last 12 months": { from: addDays(today, -364), to: today },
        "All time": { from: undefined, to: undefined },
    } as Record<string, { from?: string; to?: string }>;
}

export function Dashboard({
    accounts,
    transactions,
    rules,
    tags,
    about,
    dashboards,
    chats,
    connected,
    syncStatus,
    today,
    ai,
}: {
    accounts: Account[];
    transactions: Transaction[];
    rules: Rule[];
    tags: string[];
    about: string;
    dashboards: SavedDashboard[];
    chats: ChatSummary[];
    connected: boolean;
    syncStatus: SyncStatus | null;
    today: string;
    ai: AiConfig | string;
}) {
    const ranges = useMemo(() => presets(today), [today]);
    const [tab, setTab] = useState<(typeof TABS)[number]>(
        accounts.length ? "Overview" : "Settings",
    );
    // Loaded on the first visit, then kept, so switching tabs doesn't ask SnapTrade again.
    const [investing, setInvesting] = useState(false);
    const [filter, setFilter] = useState<Filter>(ranges["This month"]);
    const visible = accounts.filter((a) => !a.hidden);
    const currencies = useMemo(
        () =>
            [...new Set(accounts.filter((a) => !a.hidden).map((a) => a.currency))].sort(),
        [accounts],
    );
    const [picked, setCurrency] = useState("CAD");
    const currency = currencies.includes(picked) ? picked : (currencies[0] ?? "CAD");
    // The dashboard being made in chat, and the saved one on screen.
    const [preview, setPreview] = useState<DashboardDraft | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    const context = useMemo(
        () => ({ accounts, transactions, tags, currency, today }),
        [accounts, transactions, tags, currency, today],
    );
    const [syncing, startSync] = useTransition();
    const [note, setNote] = useState("");

    const change = (f: Partial<Filter>) => setFilter((old) => ({ ...old, ...f }));
    const toggle = (key: "category" | "merchant", value: string) =>
        change({ [key]: filter[key] === value ? undefined : value });

    // ponytail: recomputed on every render; wrap in useMemo if typing ever feels slow.
    const view = (() => {
        const ids = new Set(
            accounts.filter((a) => a.currency === currency).map((a) => a.id),
        );
        const mine = transactions.filter((t) => ids.has(t.accountId));
        const rows = filterTransactions(mine, filter);
        const ranked = (f: Filter, key: (t: Transaction) => string, limit: number) =>
            groupTotals(filterTransactions(mine, f), key)
                .filter((g) => g.spending > 0)
                .sort((a, b) => b.spending - a.spending)
                .slice(0, limit);
        return {
            rows,
            sum: totals(rows),
            split: splitNet(rows, accounts, transactions),
            // Each chart ignores its own filter so you can switch between bars.
            months: groupTotals(
                filterTransactions(mine, { ...filter, from: undefined, to: undefined }),
                (t) => t.date.slice(0, 7),
            )
                .sort((a, b) => a.name.localeCompare(b.name))
                .slice(-12),
            categories: ranked({ ...filter, category: undefined }, (t) => t.category, 20),
            merchants: ranked(
                { ...filter, merchant: undefined },
                (t) => merchantOf(t.description),
                12,
            ),
        };
    })();

    const range =
        Object.keys(ranges).find(
            (k) => ranges[k].from === filter.from && ranges[k].to === filter.to,
        ) ?? "Custom";
    const { income, spending, net } = view.sum;
    const { cash } = view.split;
    const settled = net - cash; // both only bridge purchases or rent until payday
    // Following money between accounts only adds up when nothing but dates is filtered.
    const whole =
        !filter.accountId && !filter.category && !filter.merchant && !filter.search;
    const chips = (["category", "merchant", "search"] as const).filter((k) => filter[k]);

    return (
        <main
            className={`mx-auto space-y-4 p-4 sm:p-6 ${tab === "Chat" && preview ? "max-w-[110rem]" : "max-w-6xl"}`}
        >
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-black">Finance</h1>
                    {connected && (
                        <p className="text-xs text-slate-400">
                            {syncStatus?.at ? (
                                <>
                                    Last refreshed <LocalTime at={syncStatus.at} />
                                </>
                            ) : (
                                "Not refreshed yet"
                            )}
                        </p>
                    )}
                </div>
                <div className="flex gap-2">
                    {connected && (
                        <button
                            className={quiet}
                            disabled={syncing}
                            onClick={() =>
                                startSync(async () => setNote((await syncNow()).message))
                            }
                        >
                            <RefreshCw size={16} className={syncing ? "animate-spin" : ""} />
                            {syncing ? "Syncing…" : "Sync now"}
                        </button>
                    )}
                    <button
                        className={quiet}
                        aria-label="Sign out"
                        onClick={() => signOut({ callbackUrl: "/finance" })}
                    >
                        <LogOut size={16} />
                    </button>
                </div>
            </header>

            {note && (
                <p role="status" className="text-sm text-slate-300">
                    {note}
                </p>
            )}
            {!!syncStatus?.problems.length && (
                <div
                    role="alert"
                    className="rounded-xl border border-orange-400/50 p-3 text-sm text-orange-200"
                >
                    <p className="font-bold">
                        The last bank sync had a problem, so some numbers may be out of date.
                    </p>
                    <ul className="list-inside list-disc">
                        {syncStatus.problems.map((p, i) => (
                            <li key={i}>{p}</li>
                        ))}
                    </ul>
                    <a
                        className="underline"
                        href="https://beta-bridge.simplefin.org/my-account"
                        target="_blank"
                        rel="noreferrer"
                    >
                        Fix it on SimpleFIN
                    </a>
                </div>
            )}

            <nav className="flex flex-wrap gap-2">
                {TABS.map((t) => (
                    <button
                        key={t}
                        aria-current={tab === t ? "page" : undefined}
                        className={`${quiet} ${tab === t ? "bg-white/15 font-bold" : ""}`}
                        onClick={() => {
                            setTab(t);
                            if (t === "Investments") setInvesting(true);
                        }}
                    >
                        {t}
                    </button>
                ))}
            </nav>

            {tab === "Settings" && (
                <Settings
                    accounts={accounts}
                    rules={rules}
                    tags={tags}
                    about={about}
                    connected={connected}
                />
            )}
            {/* Kept mounted so switching tabs doesn't lose the conversation. */}
            <div hidden={tab !== "Chat"}>
                <Chat
                    ai={ai}
                    past={chats}
                    dashboards={dashboards}
                    context={context}
                    preview={preview}
                    onPreview={setPreview}
                    onSaved={(id) => {
                        setPreview(null);
                        setOpenId(id);
                        setTab("Dashboards");
                    }}
                />
            </div>

            {investing && (
                <div hidden={tab !== "Investments"}>
                    <Investments />
                </div>
            )}

            {tab === "Dashboards" && (
                <Dashboards
                    saved={dashboards}
                    context={context}
                    openId={openId}
                    onOpen={setOpenId}
                    onEdit={(d) => {
                        // Only the parts the chat needs: not the undo copy.
                        setPreview(d && { id: d.id, name: d.name, blocks: d.blocks });
                        setTab("Chat");
                    }}
                />
            )}

            {tab === "Overview" && (
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        <select
                            aria-label="Date range"
                            className={field}
                            value={range}
                            onChange={(e) => change(ranges[e.target.value])}
                        >
                            {Object.keys(ranges).map((k) => (
                                <option key={k}>{k}</option>
                            ))}
                            <option disabled>Custom</option>
                        </select>
                        <input
                            type="date"
                            aria-label="From"
                            className={field}
                            value={filter.from ?? ""}
                            onChange={(e) => change({ from: e.target.value || undefined })}
                        />
                        <input
                            type="date"
                            aria-label="To"
                            className={field}
                            value={filter.to ?? ""}
                            onChange={(e) => change({ to: e.target.value || undefined })}
                        />
                        <select
                            aria-label="Account"
                            className={`${field} max-w-48`}
                            value={filter.accountId ?? ""}
                            onChange={(e) =>
                                change({ accountId: e.target.value || undefined })
                            }
                        >
                            <option value="">All accounts</option>
                            {visible
                                .filter((a) => a.currency === currency)
                                .map((a) => (
                                    <option key={a.id} value={a.id}>
                                        {a.institution} {a.name}
                                    </option>
                                ))}
                        </select>
                        <select
                            aria-label="Tag"
                            className={`${field} max-w-48`}
                            value={filter.category ?? ""}
                            onChange={(e) =>
                                change({ category: e.target.value || undefined })
                            }
                        >
                            <option value="">All tags</option>
                            {tags.map((c) => (
                                <option key={c}>{c}</option>
                            ))}
                        </select>
                        {currencies.length > 1 && (
                            <select
                                aria-label="Currency"
                                className={field}
                                value={currency}
                                onChange={(e) => {
                                    setCurrency(e.target.value);
                                    change({ accountId: undefined });
                                }}
                            >
                                {currencies.map((c) => (
                                    <option key={c}>{c}</option>
                                ))}
                            </select>
                        )}
                        <input
                            type="search"
                            aria-label="Search descriptions"
                            placeholder="Search"
                            className={`${field} min-w-32 flex-1`}
                            value={filter.search ?? ""}
                            onChange={(e) => change({ search: e.target.value || undefined })}
                        />
                    </div>
                    {!!chips.length && (
                        <div className="flex flex-wrap gap-2">
                            {chips.map((k) => (
                                <button
                                    key={k}
                                    className={quiet}
                                    aria-label={`Clear ${k === "category" ? "tag" : k} filter`}
                                    onClick={() => change({ [k]: undefined })}
                                >
                                    {filter[k]} <X size={14} />
                                </button>
                            ))}
                        </div>
                    )}

                    <dl className="grid grid-cols-2 gap-4 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none">
                        {[
                            ["Income", formatCents(income, currency)],
                            ["Spending", formatCents(spending, currency)],
                            ["Left after spending", formatCents(net, currency)],
                            ...(whole
                                ? [
                                      [
                                          settled < 0
                                              ? "Put on cards & credit line"
                                              : "Paid off cards & credit line",
                                          formatCents(Math.abs(settled), currency),
                                      ],
                                      ["Kept in cash", formatCents(cash, currency)],
                                  ]
                                : []),
                        ].map(([label, value]) => (
                            <div key={label} className={card}>
                                <dt className="text-sm text-slate-400">{label}</dt>
                                <dd className="text-xl font-semibold sm:text-2xl">{value}</dd>
                            </div>
                        ))}
                    </dl>
                    <p className="text-xs text-slate-400">
                        Transfers and card payments aren&apos;t counted. Spending is net of
                        refunds.
                        {whole &&
                            " What's left stayed in your bank accounts or paid off earlier purchases and borrowing: payments to cards and credit lines, minus what you newly put on them."}
                    </p>

                    <MonthlyChart
                        months={view.months}
                        selected={(m) =>
                            m >= (filter.from ?? "").slice(0, 7) &&
                            m <= (filter.to ?? "9999").slice(0, 7)
                        }
                        currency={currency}
                        onPick={(m) =>
                            change(
                                m === today.slice(0, 7)
                                    ? ranges["This month"]
                                    : monthRange(m),
                            )
                        }
                    />
                    {whole ? (
                        <MoneyFlow rows={view.rows} accounts={accounts} currency={currency} />
                    ) : (
                        <p className="text-xs text-slate-400">
                            Clear the account, tag, merchant and search filters to see money
                            flow.
                        </p>
                    )}
                    <div className="grid gap-4 md:grid-cols-2">
                        <RankedBars
                            title="Spending by tag"
                            rows={view.categories}
                            currency={currency}
                            selected={filter.category}
                            onPick={(c) => toggle("category", c)}
                        />
                        <RankedBars
                            title="Top merchants"
                            rows={view.merchants}
                            currency={currency}
                            selected={filter.merchant}
                            onPick={(m) => toggle("merchant", m)}
                        />
                    </div>

                    <section className={card}>
                        <h2 className="mb-3 font-bold">Balances</h2>
                        <ul className="divide-y divide-white/5 text-sm">
                            {visible.map((a) => (
                                <li key={a.id} className="flex justify-between gap-3 py-2">
                                    <span>
                                        {a.name}
                                        <span className="block text-xs text-slate-400">
                                            {a.institution || "CSV"}
                                            {a.balanceDate && ` · as of ${a.balanceDate}`}
                                        </span>
                                    </span>
                                    <span className="tabular-nums">
                                        {a.balanceCents === null
                                            ? "Not available"
                                            : formatCents(a.balanceCents, a.currency)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </section>

                    {typeof ai !== "string" && (
                        <SuggestTags
                            all={transactions}
                            tags={tags}
                            accounts={accounts}
                            currency={currency}
                            canSearch={ai.provider !== "ollama"}
                        />
                    )}
                    <Transactions
                        key={JSON.stringify(filter)}
                        rows={view.rows}
                        all={transactions}
                        tags={tags}
                        accounts={accounts}
                        currency={currency}
                    />
                </>
            )}
        </main>
    );
}
