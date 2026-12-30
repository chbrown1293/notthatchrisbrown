"use client";

import {
    columnsOf,
    defaultFormat,
    formatDate,
    formatValue,
    resolvePeriod,
    runBlock,
    scope,
    type Context,
    type Row,
} from "@/lib/finance/dashboard";
import type { Block, BlockData, Format } from "@/lib/finance/dashboardSchema";
import { useMemo } from "react";
import { HtmlBlock } from "./HtmlBlock";
import { MoneyFlow } from "./MoneyFlow";
import { card, INCOME_COLOR, SPENDING_COLOR } from "./ui";
import { VegaChart } from "./VegaChart";

// Sized by the space the blocks have, not the screen: the chat shows them in a narrower column.
const WIDTHS = { full: "@2xl:col-span-6", half: "@2xl:col-span-3", third: "@2xl:col-span-2" };

type OnFix = (problem: string) => void;

export function Blocks({
    blocks,
    context,
    onFix,
}: {
    blocks: Block[];
    context: Context;
    onFix?: OnFix;
}) {
    return (
        <div className="@container">
            <div className="grid gap-4 @2xl:grid-cols-6">
                {blocks.map((b, i) => (
                    <div key={i} className={`min-w-0 ${WIDTHS[b.width ?? "full"]}`}>
                        <BlockView block={b} context={context} onFix={onFix} />
                    </div>
                ))}
            </div>
        </div>
    );
}

function BlockView({ block, context, onFix }: { block: Block; context: Context; onFix?: OnFix }) {
    const { currency } = context;
    const result = useMemo(() => {
        try {
            return runBlock(block, context);
        } catch (e) {
            return { error: e instanceof Error ? e.message : "Something went wrong" };
        }
    }, [block, context]);
    const columns = useMemo(
        () => ("data" in block && block.data ? columnsOf(block.data) : []),
        [block],
    );
    const heading = block.title && <h3 className="mb-2 font-bold">{block.title}</h3>;

    if ("error" in result)
        return (
            <section className={card}>
                {heading}
                <p role="alert" className="text-sm text-orange-300">
                    This block needs fixing: {result.error}. Ask the chat to update it.
                </p>
            </section>
        );
    const { rows } = result;

    if (block.type === "html")
        return (
            <section className={card}>
                {heading}
                <HtmlBlock
                    title={block.title ?? "Custom block"}
                    html={block.html}
                    sources={result.sources!}
                    currency={currency}
                    onFix={onFix}
                />
                <details className="mt-3 text-sm">
                    <summary className="cursor-pointer text-slate-300">Show the numbers</summary>
                    {block.sources.map((s) => (
                        <div key={s.name} className="mt-3">
                            <h4 className="text-slate-400">{s.name.replaceAll("_", " ")}</h4>
                            <Table data={s.data} rows={result.sources![s.name]} currency={currency} />
                        </div>
                    ))}
                </details>
            </section>
        );

    if (block.type === "money_flow") {
        const { from, to } = resolvePeriod(block.period, context);
        return (
            <MoneyFlow
                title={block.title}
                rows={scope(context).transactions.filter((t) => t.date >= from && t.date <= to)}
                accounts={context.accounts}
                currency={currency}
            />
        );
    }
    if (block.type === "text")
        return (
            <section className={`${card} h-full`}>
                {heading}
                {/* Plain text only: nothing the AI writes becomes HTML or a link. */}
                <p className="text-sm break-words whitespace-pre-wrap text-slate-200">
                    {"text" in result && result.text}
                </p>
                {block.written && block.text.length > 80 && (
                    <p className="mt-2 text-xs text-slate-400">
                        Written {formatDate(block.written, "day")}. Figures update; the wording
                        doesn&apos;t.
                    </p>
                )}
            </section>
        );
    if (block.type === "number") {
        const format = block.format ?? defaultFormat(block.data, block.value);
        const value = rows[0][block.value] as number | null;
        const other = block.compare ? (rows[0][block.compare] as number | null) : null;
        return (
            <section className={`${card} h-full`}>
                <h3 className="text-sm text-slate-400">{block.title}</h3>
                <p className="text-xl font-semibold sm:text-2xl">
                    {formatValue(value, format, currency)}
                </p>
                {other !== null && value !== null && (
                    <p className="mt-1 text-xs text-slate-400">
                        {value === other
                            ? "The same as "
                            : `${formatValue(Math.abs(value - other), format, currency)} ${value > other ? "more" : "less"} than `}
                        {block.compare_label ?? "before"} ({formatValue(other, format, currency)})
                    </p>
                )}
            </section>
        );
    }
    if (block.type === "goal") {
        const value = Number(rows[0][block.value] ?? 0);
        const target =
            typeof block.target === "number"
                ? block.target
                : Number(rows[0][block.target] ?? 0);
        const money = (n: number) => formatValue(Math.abs(n), "money", currency);
        const left = target - value;
        const limit = block.kind === "limit";
        const share = target > 0 ? Math.min(Math.max(value / target, 0), 1) : 0;
        return (
            <section className={`${card} h-full`}>
                <h3 className="text-sm text-slate-400">{block.title}</h3>
                <p className="text-xl font-semibold sm:text-2xl">
                    {formatValue(value, "money", currency)}{" "}
                    <span className="text-sm font-normal text-slate-400">of {money(target)}</span>
                </p>
                <div
                    role="progressbar"
                    aria-label={block.title ?? "Goal"}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(share * 100)}
                    className="my-2 h-2 overflow-hidden rounded bg-white/10"
                >
                    <div
                        className="h-full"
                        style={{
                            width: `${share * 100}%`,
                            background: limit && left < 0 ? SPENDING_COLOR : INCOME_COLOR,
                        }}
                    />
                </div>
                <p className="text-xs text-slate-400">
                    {limit
                        ? left < 0
                            ? `Over by ${money(left)}`
                            : `${money(left)} left`
                        : left > 0
                          ? `${money(left)} to go`
                          : "Reached"}
                </p>
            </section>
        );
    }
    if (block.type === "table")
        return (
            <section className={card}>
                {heading}
                <Table data={block.data} rows={rows} columns={block.columns} currency={currency} />
            </section>
        );
    return (
        <section className={card}>
            {heading}
            {rows.length ? (
                <>
                    <VegaChart
                        title={block.title ?? "Chart"}
                        spec={block.spec}
                        rows={rows}
                        columns={columns}
                        height={block.height}
                    />
                    <details className="mt-3 text-sm">
                        <summary className="cursor-pointer text-slate-300">
                            Show the numbers
                        </summary>
                        <Table data={block.data} rows={rows} currency={currency} />
                    </details>
                </>
            ) : (
                <p className="text-sm text-slate-400">Nothing in these dates yet.</p>
            )}
        </section>
    );
}

function Table({
    data,
    rows,
    columns,
    currency,
}: {
    data: BlockData;
    rows: Row[];
    columns?: { field: string; title?: string; format?: Format }[];
    currency: string;
}) {
    const shown = columns ?? columnsOf(data).map((field) => ({ field, title: undefined, format: undefined }));
    const isDate = (v: unknown): v is string =>
        typeof v === "string" && /^\d{4}-\d{2}-\d{2}T00:00:00$/.test(v);
    if (!rows.length) return <p className="text-sm text-slate-400">Nothing in these dates yet.</p>;
    return (
        <div className="max-h-96 overflow-auto">
            <table className="w-full text-sm">
                <thead className="sticky top-0 bg-[#142114] text-left text-xs text-slate-400">
                    <tr>
                        {shown.map((c) => (
                            <th
                                key={c.field}
                                className={`py-2 pr-4 font-normal ${rows.some((r) => typeof r[c.field] === "number") ? "text-right" : ""}`}
                            >
                                {c.title ??
                                    (c.field[0].toUpperCase() + c.field.slice(1)).replaceAll("_", " ")}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                    {rows.map((r, i) => (
                        <tr key={i}>
                            {shown.map((c) => {
                                const v = r[c.field];
                                return (
                                    <td
                                        key={c.field}
                                        className={`py-2 pr-4 ${typeof v === "number" ? "text-right whitespace-nowrap tabular-nums" : ""}`}
                                    >
                                        {isDate(v)
                                            ? formatDate(v, c.field)
                                            : formatValue(
                                                  v,
                                                  c.format ?? defaultFormat(data, c.field),
                                                  currency,
                                              )}
                                    </td>
                                );
                            })}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
