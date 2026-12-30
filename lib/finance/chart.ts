// Checks and compiles the AI's Vega-Lite charts. Loaded only when a chart is needed.

import { parse, type Spec } from "vega";
import { compile, type TopLevelSpec } from "vega-lite";
import type { Row } from "./dashboard.ts";

// Charts draw our rows and nothing else: no loading, links, pictures or outside page elements.
const FORBIDDEN = new Set(["data", "datasets", "url", "href", "element", "usermeta", "from"]);

// Checked in this order for colour-blind separation and contrast against #142114.
const COLORS = [
    "#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263",
];

const CONFIG = {
    background: "transparent",
    view: { stroke: null },
    font: "Arial, Helvetica, sans-serif", // a real name, so label widths are measured right
    mark: { tooltip: true, color: COLORS[0] },
    bar: { cornerRadiusEnd: 4, timeUnitBandSize: 0.7 },
    line: { strokeWidth: 2 },
    range: { category: COLORS, heatmap: ["#1f3a5c", "#9cc9ff"], ramp: ["#1f3a5c", "#9cc9ff"] },
    title: { color: "#ffffff", subtitleColor: "#94a3b8", fontSize: 13 },
    axis: {
        labelColor: "#94a3b8",
        labelFontSize: 11,
        labelOverlap: true, // skip labels that would collide on a phone
        titleColor: "#cbd5e1",
        gridColor: "#ffffff1a",
        domainColor: "#ffffff33",
        tickColor: "#ffffff33",
        titleFontWeight: "normal",
    },
    // Underneath, so it doesn't squeeze the chart on a phone.
    legend: {
        orient: "bottom",
        columns: 2,
        columnPadding: 16,
        rowPadding: 6,
        labelColor: "#cbd5e1",
        labelFontSize: 12,
        titleColor: "#cbd5e1",
        titleFontWeight: "normal",
    },
    header: { labelColor: "#cbd5e1", titleColor: "#cbd5e1" },
    text: { color: "#ffffff" },
    rule: { color: "#cbd5e1" },
};

/** Our theme, with the chart's own settings on top. */
const themed = (own: Record<string, unknown> = {}) => ({
    ...CONFIG,
    ...Object.fromEntries(
        Object.entries(own).map(([k, v]) => {
            const base = (CONFIG as Record<string, unknown>)[k];
            const merge = v && typeof v === "object" && base && typeof base === "object";
            return [k, merge ? { ...base, ...v } : v];
        }),
    ),
});

function walk(value: unknown, visit: (key: string, value: unknown) => void) {
    if (Array.isArray(value)) value.forEach((v) => walk(v, visit));
    else if (value && typeof value === "object")
        for (const [k, v] of Object.entries(value)) {
            visit(k, v);
            walk(v, visit);
        }
}

function check(spec: Record<string, unknown>, columns: string[]) {
    // Names a transform makes, plus the ones Vega-Lite picks when "as" is left out.
    const known = new Set([...columns, "key", "value", "density", "count", "prob"]);
    const used = new Set<string>();
    walk(spec, (key, value) => {
        if (FORBIDDEN.has(key)) throw new Error(`Charts can't use "${key}"`);
        if (key === "mark" || key === "type")
            if (value === "image") throw new Error("Charts can't use images");
        if (key === "as") [value].flat().forEach((v) => known.add(String(v)));
        if (key === "field" && typeof value === "string") used.add(value);
    });
    const missing = [...used].filter((f) => !known.has(f));
    if (missing.length)
        throw new Error(`No column called ${missing.join(", ")}. Columns: ${columns.join(", ")}`);
}

/** A ready-to-draw Vega spec, plus anything Vega-Lite ignored. Throws if it can't be drawn. */
export function compileChart(
    spec: Record<string, unknown>,
    rows: Row[],
    columns: string[],
    height = 260,
) {
    check(spec, columns);
    const composed = ["facet", "concat", "hconcat", "vconcat", "repeat"].some((k) => k in spec);
    const full = {
        // Grids of charts can't stretch to fit, so they keep their own size and scroll.
        ...(!composed && { width: "container", height }),
        ...spec,
        $schema: undefined,
        ...(!composed && { autosize: { type: "fit-x", contains: "padding" } }),
        config: themed(spec.config as Record<string, unknown> | undefined),
        data: { values: rows },
    };
    const warnings: string[] = [];
    const quiet = {
        level: () => quiet,
        error: (...a: unknown[]) => (warnings.push(a.join(" ")), quiet),
        warn: (...a: unknown[]) => (warnings.push(a.join(" ")), quiet),
        info: () => quiet,
        debug: () => quiet,
    };
    const vega = compile(full as unknown as TopLevelSpec, {
        logger: quiet as never,
    }).spec as Spec;
    // ast: expressions are interpreted, never turned into JavaScript functions.
    const runtime = parse(vega, undefined, { ast: true } as never);
    return { runtime, warnings };
}
