"use client";

import {
    changeTag,
    connectSimplefin,
    createAccount,
    deleteRule,
    importCsvText,
    saveAbout,
    updateAccount,
} from "@/app/finance/actions";
import {
    FIXED_TAGS,
    formatCents,
    guessMapping,
    mapCsv,
    parseCsv,
    type Account,
    type CsvMapping,
    type Kind,
    type Rule,
} from "@/lib/finance/core";
import { useMemo, useState, useTransition } from "react";
import { button, card, field, quiet } from "./ui";

type Say = (r: { ok: boolean; message: string }) => void;

export function Settings({
    accounts,
    rules,
    tags,
    about,
    connected,
}: {
    accounts: Account[];
    rules: Rule[];
    tags: string[];
    about: string;
    connected: boolean;
}) {
    const [note, setNote] = useState<{ ok: boolean; message: string } | null>(null);
    return (
        <div className="space-y-4">
            {note && (
                <p
                    role="status"
                    className={`rounded-xl border p-3 text-sm ${note.ok ? "border-lime-400/30" : "border-orange-400/50 text-orange-200"}`}
                >
                    {note.message}
                </p>
            )}
            <About about={about} say={setNote} />
            <Connect connected={connected} say={setNote} />
            <Accounts accounts={accounts} say={setNote} />
            <Import accounts={accounts} say={setNote} />
            <Tags tags={tags} say={setNote} />
            <Rules rules={rules} say={setNote} />
        </div>
    );
}

function About({ about, say }: { about: string; say: Say }) {
    const [text, setText] = useState(about);
    const [busy, start] = useTransition();
    return (
        <section className={card}>
            <h2 className="mb-1 font-bold">About my finances</h2>
            <p id="about-help" className="mb-3 text-sm text-slate-400">
                The AI chat gets this with every question. Say how your money moves, what
                you&apos;re saving for, and anything it could misread. Leave out passwords and
                full account numbers.
            </p>
            <form
                className="space-y-3"
                onSubmit={(e) => {
                    e.preventDefault();
                    start(async () => say(await saveAbout(text)));
                }}
            >
                <textarea
                    aria-label="About my finances"
                    aria-describedby="about-help"
                    className={`${field} block w-full`}
                    rows={6}
                    maxLength={6000}
                    placeholder="I'm paid every two weeks into one account, then move money to another to pay my cards…"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                />
                <button className={button} disabled={busy || text.trim() === about}>
                    Save
                </button>
            </form>
        </section>
    );
}

function Connect({ connected, say }: { connected: boolean; say: Say }) {
    const [token, setToken] = useState("");
    const [busy, start] = useTransition();
    return (
        <section className={card}>
            <h2 className="mb-1 font-bold">Bank sync</h2>
            <p className="mb-3 text-sm text-slate-400">
                {connected
                    ? "SimpleFIN is connected. Paste a new token only to replace the connection."
                    : "Create a setup token at SimpleFIN, then paste it here. Each token works once."}{" "}
                <a
                    className="text-lime-400 underline"
                    href="https://beta-bridge.simplefin.org/my-account"
                    target="_blank"
                    rel="noreferrer"
                >
                    Open SimpleFIN
                </a>
            </p>
            <form
                className="flex flex-wrap gap-2"
                onSubmit={(e) => {
                    e.preventDefault();
                    start(async () => {
                        const r = await connectSimplefin(token);
                        setToken("");
                        say(r);
                    });
                }}
            >
                <input
                    type="password"
                    autoComplete="off"
                    required
                    aria-label="SimpleFIN setup token"
                    placeholder="Setup token"
                    className={`${field} min-w-0 flex-1`}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                />
                <button className={connected ? quiet : button} disabled={busy}>
                    {busy ? "Connecting…" : connected ? "Replace" : "Connect"}
                </button>
            </form>
        </section>
    );
}

function Accounts({ accounts, say }: { accounts: Account[]; say: Say }) {
    const [busy, start] = useTransition();
    const [name, setName] = useState("");
    const [kind, setKind] = useState<Kind>("bank");
    const [currency, setCurrency] = useState("CAD");
    const kinds = (
        <>
            <option value="bank">Bank account</option>
            <option value="credit">Card or loan</option>
        </>
    );
    const update = (a: Account, change: Partial<Account>) =>
        start(async () => {
            const next = { ...a, ...change };
            say(await updateAccount(a.id, next.kind, next.hidden));
        });
    return (
        <section className={card}>
            <h2 className="mb-1 font-bold">Accounts</h2>
            <p className="mb-3 text-sm text-slate-400">
                Check that each type is right: unrecognized deposits count as income on
                a bank account but not on a card, credit line or loan.
            </p>
            <ul className="mb-4 divide-y divide-white/5">
                {accounts.map((a) => (
                    <li
                        key={a.id}
                        className="flex flex-wrap items-center gap-3 py-2 text-sm"
                    >
                        <span className="min-w-40 flex-1">
                            {a.name}
                            <span className="block text-xs text-slate-400">
                                {a.institution || "CSV"} · {a.currency}
                            </span>
                        </span>
                        <select
                            aria-label={`Type of ${a.name}`}
                            className={field}
                            value={a.kind}
                            disabled={busy}
                            onChange={(e) => update(a, { kind: e.target.value as Kind })}
                        >
                            {kinds}
                        </select>
                        <label className="flex items-center gap-2">
                            <input
                                type="checkbox"
                                checked={!a.hidden}
                                disabled={busy}
                                onChange={(e) => update(a, { hidden: !e.target.checked })}
                            />
                            Include
                        </label>
                    </li>
                ))}
            </ul>
            <form
                className="flex flex-wrap gap-2"
                onSubmit={(e) => {
                    e.preventDefault();
                    start(async () => {
                        const r = await createAccount(name, kind, currency);
                        if (r.ok) setName("");
                        say(r);
                    });
                }}
            >
                <input
                    required
                    maxLength={100}
                    aria-label="New account name"
                    placeholder="Add an account for CSV files"
                    className={`${field} min-w-0 flex-1`}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                />
                <select
                    aria-label="New account type"
                    className={field}
                    value={kind}
                    onChange={(e) => setKind(e.target.value as Kind)}
                >
                    {kinds}
                </select>
                <select
                    aria-label="New account currency"
                    className={field}
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                >
                    <option>CAD</option>
                    <option>USD</option>
                </select>
                <button className={quiet} disabled={busy}>
                    Add
                </button>
            </form>
        </section>
    );
}

function Import({ accounts, say }: { accounts: Account[]; say: Say }) {
    const [accountId, setAccountId] = useState("");
    const [csv, setCsv] = useState("");
    const [mapping, setMapping] = useState<CsvMapping | null>(null);
    const [fileKey, setFileKey] = useState(0);
    const [busy, start] = useTransition();
    const account = accounts.find((a) => a.id === accountId);
    const rows = useMemo(() => parseCsv(csv), [csv]);
    const preview = useMemo(
        () => (mapping ? mapCsv(rows, mapping) : null),
        [rows, mapping],
    );
    const width = Math.max(0, ...rows.slice(0, 20).map((r) => r.length));

    const reset = () => {
        setCsv("");
        setMapping(null);
        setFileKey((k) => k + 1);
    };
    const column = (
        label: string,
        key: "date" | "description" | "description2" | "amount" | "debit" | "credit",
        optional = false,
    ) =>
        mapping && (
            <label className="text-xs text-slate-400">
                {label}
                <select
                    className={`${field} mt-1 block w-full text-slate-200`}
                    value={mapping[key] ?? ""}
                    onChange={(e) =>
                        setMapping({
                            ...mapping,
                            [key]: e.target.value === "" ? null : Number(e.target.value),
                        })
                    }
                >
                    {optional && <option value="">None</option>}
                    {Array.from({ length: width }, (_, i) => (
                        <option key={i} value={i}>
                            {i + 1}: {(rows[0]?.[i] ?? "").slice(0, 24)}
                        </option>
                    ))}
                </select>
            </label>
        );
    const check = (label: string, checked: boolean, set: (v: boolean) => void) => (
        <label className="flex items-center gap-2 text-sm">
            <input
                type="checkbox"
                checked={checked}
                onChange={(e) => set(e.target.checked)}
            />
            {label}
        </label>
    );

    return (
        <section className={card}>
            <h2 className="mb-1 font-bold">Import a CSV</h2>
            <p className="mb-3 text-sm text-slate-400">
                For older history, or a bank that won&apos;t stay connected. Importing
                the same dates again won&apos;t create duplicates.
            </p>
            <div className="flex flex-wrap gap-2">
                <select
                    aria-label="Account to import into"
                    className={field}
                    value={accountId}
                    onChange={(e) => {
                        setAccountId(e.target.value);
                        reset();
                    }}
                >
                    <option value="">Choose an account</option>
                    {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                            {a.institution} {a.name}
                        </option>
                    ))}
                </select>
                <input
                    key={fileKey}
                    type="file"
                    accept=".csv,text/csv"
                    aria-label="CSV file"
                    disabled={!account}
                    className="text-sm file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-white/10 file:px-4 file:py-2 file:text-slate-200 disabled:opacity-50"
                    onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return reset();
                        if (file.size > 3_500_000)
                            return say({ ok: false, message: "That file is too large (3.5 MB limit)." });
                        const text = await file.text();
                        setCsv(text);
                        setMapping(account?.csvMapping ?? guessMapping(parseCsv(text)));
                    }}
                />
            </div>
            {mapping && preview && (
                <div className="mt-4 space-y-4">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {column("Date", "date")}
                        {column("Description", "description")}
                        {column("More description", "description2", true)}
                        {mapping.amount !== null
                            ? column("Amount", "amount")
                            : [
                                  <div key="out">{column("Money out", "debit", true)}</div>,
                                  <div key="in">{column("Money in", "credit", true)}</div>,
                              ]}
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                        {check("First row is a header", mapping.hasHeader, (v) =>
                            setMapping({ ...mapping, hasHeader: v }),
                        )}
                        {check("Dates are day/month", mapping.dayFirst, (v) =>
                            setMapping({ ...mapping, dayFirst: v }),
                        )}
                        {check("Separate in and out columns", mapping.amount === null, (v) =>
                            setMapping({
                                ...mapping,
                                amount: v ? null : 2,
                                debit: v ? 2 : null,
                                credit: v ? 3 : null,
                            }),
                        )}
                        {check("Flip signs", mapping.flip, (v) =>
                            setMapping({ ...mapping, flip: v }),
                        )}
                    </div>
                    <p className="text-sm">
                        Purchases should show as <strong>negative</strong>. If they
                        don&apos;t, tick “Flip signs”.
                    </p>
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <tbody>
                                {preview.rows.slice(0, 8).map((r, i) => (
                                    <tr key={i} className="border-t border-white/5">
                                        <td className="py-1.5 pr-3 whitespace-nowrap">{r.date}</td>
                                        <td className="py-1.5 pr-3">{r.description}</td>
                                        <td className="py-1.5 text-right whitespace-nowrap tabular-nums">
                                            {formatCents(r.amountCents, account?.currency ?? "CAD")}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {preview.errors.length > 0 && (
                        <details className="text-sm text-orange-200">
                            <summary className="cursor-pointer">
                                Rows that can&apos;t be read and will be skipped:{" "}
                                {preview.errors.length}
                            </summary>
                            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs">
                                {preview.errors.map((e) => (
                                    <li key={e.line}>
                                        Row {e.line}: {e.reason} ({e.text})
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                    <div className="flex gap-2">
                        <button
                            className={button}
                            disabled={busy || !preview.rows.length}
                            onClick={() =>
                                start(async () => {
                                    const r = await importCsvText(accountId, csv, mapping);
                                    if (r.ok) reset();
                                    say(r);
                                })
                            }
                        >
                            {busy ? "Importing…" : `Import ${preview.rows.length} transactions`}
                        </button>
                        <button className={quiet} onClick={reset}>
                            Cancel
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}

function Tags({ tags, say }: { tags: string[]; say: Say }) {
    const [busy, start] = useTransition();
    return (
        <section className={card}>
            <h2 className="mb-1 font-bold">Tags</h2>
            <p className="mb-3 text-sm text-slate-400">
                To add a tag, pick “New tag…” on any transaction.
            </p>
            <ul className="space-y-2 text-sm">
                {tags
                    .filter((t) => !FIXED_TAGS.includes(t))
                    .map((t) => (
                        <li key={t}>
                            <form
                                className="flex flex-wrap items-center gap-2"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    const to = String(new FormData(e.currentTarget).get("name"));
                                    start(async () => say(await changeTag(t, to)));
                                }}
                            >
                                <input
                                    name="name"
                                    aria-label={`Name of tag ${t}`}
                                    className={`${field} min-w-32 flex-1`}
                                    defaultValue={t}
                                    maxLength={40}
                                    required
                                />
                                <button className={quiet} disabled={busy}>
                                    Rename
                                </button>
                                <button
                                    type="button"
                                    className={quiet}
                                    disabled={busy}
                                    aria-label={`Delete tag ${t}`}
                                    onClick={() => {
                                        if (
                                            confirm(
                                                `Delete “${t}” and its rules? Its transactions go back to automatic tagging.`,
                                            )
                                        )
                                            start(async () => say(await changeTag(t, null)));
                                    }}
                                >
                                    Delete
                                </button>
                            </form>
                        </li>
                    ))}
            </ul>
        </section>
    );
}

function Rules({ rules, say }: { rules: Rule[]; say: Say }) {
    const [busy, start] = useTransition();
    if (!rules.length) return null;
    return (
        <section className={card}>
            <h2 className="mb-3 font-bold">Your tag rules</h2>
            <ul className="divide-y divide-white/5 text-sm">
                {rules.map((r) => (
                    <li key={r.pattern} className="flex items-center gap-3 py-2">
                        <span className="flex-1">
                            Contains “{r.pattern}”: {r.category}
                        </span>
                        <button
                            className={quiet}
                            disabled={busy}
                            aria-label={`Remove rule for ${r.pattern}`}
                            onClick={() =>
                                start(async () => say(await deleteRule(r.pattern)))
                            }
                        >
                            Remove
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}
