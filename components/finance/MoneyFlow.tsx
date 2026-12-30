"use client";

import {
    formatCents,
    moneyFlow,
    type Account,
    type FlowLink,
    type FlowNode,
    type Transaction,
} from "@/lib/finance/core";
import { useEffect, useRef, useState } from "react";
import { card, DEBT_COLOR, INCOME_COLOR, SPENDING_COLOR } from "./ui";

const COLORS: Record<FlowNode["kind"], string> = {
    in: INCOME_COLOR,
    borrowed: DEBT_COLOR,
    "unknown-in": "#94a3b8",
    kept: INCOME_COLOR,
    spending: SPENDING_COLOR,
    debt: DEBT_COLOR,
    bank: "#94a3b8",
    unknown: "#94a3b8",
};
const SOURCES = ["in", "borrowed", "unknown-in"];
const BAR = 10;
const LABEL = 32; // two lines of text
const TALLEST = 240;

type Box = FlowNode & { x: number; y: number; h: number; cents: number };

/** Sources on the left, bank accounts in the order money passes through them, then where it went. */
function layout(links: FlowLink[], width: number) {
    const sum = (ls: FlowLink[]) => ls.reduce((s, l) => s + l.cents, 0);
    const into = (id: string) => links.filter((l) => l.to.id === id);
    const outOf = (id: string) => links.filter((l) => l.from.id === id);
    const nodes = [...new Map(links.flatMap((l) => [l.from, l.to]).map((n) => [n.id, n])).values()];
    // ponytail: orders accounts by how much they pass on; 3+ accounts paying in a circle would draw backwards.
    const passedOn = (n: FlowNode) =>
        sum(outOf(n.id).filter((l) => l.to.kind === "bank")) -
        sum(into(n.id).filter((l) => l.from.kind === "bank"));
    const banks = nodes
        .filter((n) => n.kind === "bank")
        .sort((a, b) => passedOn(b) - passedOn(a));
    const rank = (id: string) => banks.findIndex((b) => b.id === id);

    const scale = TALLEST / Math.max(1, ...banks.map((b) => sum(into(b.id))));
    const thick = (l: FlowLink) => Math.max(1.5, l.cents * scale);
    const tall = (ls: FlowLink[]) => ls.reduce((s, l) => s + thick(l), 0);
    const right = width - (width < 640 ? 122 : 240);
    const gap = right / (banks.length + 1);

    const boxes = new Map<string, Box>();
    const place = (n: FlowNode, x: number, y: number) => {
        const h = Math.max(tall(into(n.id)), tall(outOf(n.id)));
        const cents = Math.max(sum(into(n.id)), sum(outOf(n.id)));
        boxes.set(n.id, { ...n, x, y, h, cents });
        return y + h;
    };

    // Destinations, grouped by the account that pays them the most.
    const kinds = ["spending", "debt", "unknown", "kept"];
    const ends = nodes
        .filter((n) => kinds.includes(n.kind))
        .map((n) => ({
            n,
            first:
                n.kind === "kept"
                    ? // Up with the first account, so its band doesn't cross the next one.
                      Math.min(...into(n.id).map((l) => rank(l.from.id)))
                    : rank(into(n.id).sort((a, b) => b.cents - a.cents)[0].from.id),
        }))
        .sort(
            (a, b) =>
                a.first - b.first ||
                kinds.indexOf(a.n.kind) - kinds.indexOf(b.n.kind) ||
                sum(into(b.n.id)) - sum(into(a.n.id)),
        );
    let y = LABEL;
    const starts: number[] = [];
    for (const { n, first } of ends) {
        starts[first] ??= y;
        y = Math.max(place(n, right, y), y + LABEL) + 8;
    }
    let bottom = y;

    // Each later account starts below what the earlier ones pay out directly.
    y = LABEL;
    banks.forEach((b, i) => {
        const end = place(b, gap * (i + 1), i ? Math.max(starts[i] ?? 0, y) + LABEL : y);
        bottom = Math.max(bottom, end);
        y = boxes.get(b.id)!.y;
    });

    y = LABEL;
    const firstBank = banks[0] && boxes.get(banks[0].id)!;
    nodes
        .filter((n) => SOURCES.includes(n.kind))
        .map((n) => ({ n, first: Math.min(...outOf(n.id).map((l) => rank(l.to.id))) }))
        .sort((a, b) => a.first - b.first || sum(outOf(b.n.id)) - sum(outOf(a.n.id)))
        .forEach(({ n, first }) => {
            // Pass underneath the first account when the money skips it.
            if (first > 0) y = Math.max(y, firstBank.y + firstBank.h + LABEL + 8);
            y = place(n, 0, y) + LABEL + 8;
            bottom = Math.max(bottom, y - LABEL);
        });

    // Stack the bands on each side of a box in the order of what they connect to.
    const at = (id: string) => boxes.get(id)!;
    const offset = (l: FlowLink, side: FlowLink[], other: "from" | "to") => {
        const sorted = [...side].sort((a, b) => at(a[other].id).y - at(b[other].id).y);
        return tall(sorted.slice(0, sorted.indexOf(l))) + thick(l) / 2;
    };
    const bands = links.map((l) => {
        const [a, b] = [at(l.from.id), at(l.to.id)];
        const [x1, x2] = [a.x + BAR, b.x];
        const y1 = a.y + offset(l, outOf(a.id), "to");
        const y2 = b.y + offset(l, into(b.id), "from");
        const mid = (x1 + x2) / 2;
        const half = thick(l) / 2;
        return {
            ...l,
            color: COLORS[l.from.kind === "bank" ? l.to.kind : l.from.kind],
            // A filled shape: a thick stroke bulges past the bars when they're close together.
            path:
                `M${x1},${y1 - half} C${mid},${y1 - half} ${mid},${y2 - half} ${x2},${y2 - half}` +
                `V${y2 + half} C${mid},${y2 + half} ${mid},${y1 + half} ${x1},${y1 + half}Z`,
        };
    });
    return { boxes: [...boxes.values()], bands, right, gap, height: bottom + 8 };
}

export function MoneyFlow({
    title = "Money flow",
    rows,
    accounts,
    currency,
}: {
    title?: string;
    rows: Transaction[];
    accounts: Account[];
    currency: string;
}) {
    const frame = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(320);
    const [active, setActive] = useState<string | null>(null);
    useEffect(() => {
        const watch = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
        if (frame.current) watch.observe(frame.current);
        return () => watch.disconnect();
    }, []);

    const links = moneyFlow(rows, accounts);
    const { boxes, bands, right, gap, height } = layout(links, width);
    const key = (l: FlowLink) => `${l.from.id}>${l.to.id}`;
    const shown = links.find((l) => key(l) === active);
    const fit = (name: string, space: number) => {
        const max = Math.max(4, Math.floor(space / 6.6));
        return name.length > max ? name.slice(0, max - 1).trimEnd() + "…" : name;
    };

    return (
        <section className={card}>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-bold">{title}</h2>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300">
                    {[
                        ["Income or kept", INCOME_COLOR],
                        ["Spending", SPENDING_COLOR],
                        ["Borrowed or paid to cards and credit lines", DEBT_COLOR],
                    ].map(([label, color]) => (
                        <span key={label} className="flex items-center gap-1.5">
                            <span className="size-2.5 rounded-sm" style={{ background: color }} />
                            {label}
                        </span>
                    ))}
                </div>
            </div>
            <p className="mb-2 min-h-10 text-sm text-slate-300 sm:min-h-5" aria-live="polite">
                {shown ? (
                    <>
                        {shown.from.name} → {shown.to.name}:{" "}
                        <strong className="text-white">
                            {formatCents(shown.cents, currency)}
                        </strong>
                    </>
                ) : links.length ? (
                    "Thicker bands mean more money. Hover over or tap one for the amount."
                ) : (
                    "No bank account activity in these dates."
                )}
            </p>
            <div ref={frame}>
                {!!links.length && (
                    <svg
                        width={width}
                        height={height}
                        className="block max-w-full"
                        role="img"
                        aria-label="Diagram of money moving through your accounts. The same amounts are listed below."
                    >
                        {bands.map((l) => (
                            <g
                                key={key(l)}
                                fill={l.color}
                                stroke={l.color}
                                onPointerEnter={() => setActive(key(l))}
                                onPointerLeave={(e) =>
                                    e.pointerType === "mouse" && setActive(null)
                                }
                                onClick={() => setActive(key(l))}
                            >
                                <path
                                    d={l.path}
                                    stroke="none"
                                    fillOpacity={!shown ? 0.45 : active === key(l) ? 0.85 : 0.2}
                                />
                                {/* A wider invisible band, so thin ones are easy to hit. */}
                                <path d={l.path} fillOpacity={0} strokeWidth={12} strokeOpacity={0} />
                            </g>
                        ))}
                        {boxes.map((b) => {
                            const end = b.x === right;
                            const space = end ? width - right - BAR - 8 : gap - 6;
                            const x = end ? b.x + BAR + 8 : b.x;
                            const top = end ? b.y + 9 : b.y - 19;
                            return (
                                <g key={b.id}>
                                    <title>{b.name}</title>
                                    <rect
                                        x={b.x}
                                        y={b.y}
                                        width={BAR}
                                        height={Math.max(2, b.h)}
                                        rx={2}
                                        fill={COLORS[b.kind]}
                                    />
                                    <g
                                        fontSize={12}
                                        stroke="#142114"
                                        strokeWidth={3}
                                        paintOrder="stroke"
                                        className="pointer-events-none"
                                    >
                                        <text x={x} y={top} className="fill-slate-300">
                                            {fit(b.name, space)}
                                        </text>
                                        <text x={x} y={top + 14} className="fill-white font-semibold">
                                            {formatCents(b.cents, currency, true)}
                                        </text>
                                    </g>
                                </g>
                            );
                        })}
                    </svg>
                )}
            </div>
            {!!links.length && (
                <details className="mt-3 text-sm">
                    <summary className="cursor-pointer text-slate-300">Show as a list</summary>
                    <ul className="mt-2 divide-y divide-white/5">
                        {links.map((l) => (
                            <li key={key(l)} className="flex justify-between gap-3 py-1.5">
                                <span>
                                    {l.from.name} → {l.to.name}
                                </span>
                                <span className="tabular-nums">
                                    {formatCents(l.cents, currency)}
                                </span>
                            </li>
                        ))}
                    </ul>
                    <p className="mt-2 text-xs text-slate-400">
                        Shows bank account money only; card purchases appear when you pay the
                        card. “Unmatched” means the other side of a transfer isn&apos;t in these
                        dates.
                    </p>
                </details>
            )}
        </section>
    );
}
