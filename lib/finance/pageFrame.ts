// Builds the sealed page an AI-written html block runs in.

import { COLORS, CONFIG } from "./chartTheme.ts";
import type { Row } from "./dashboard.ts";

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;display:flow-root;color:#e2e8f0;background:transparent;font:14px/1.5 Arial,Helvetica,sans-serif;overflow-wrap:anywhere}
h1,h2,h3{margin:0 0 8px;color:#fff;font-size:15px}
p{margin:0 0 8px}
button,select,input{font:inherit;color:#fff;background:#ffffff1a;border:1px solid #ffffff26;border-radius:10px;padding:6px 12px;margin:0 6px 8px 0}
button{cursor:pointer}button:hover{background:#ffffff33}
option{background:#142114}
:focus-visible{outline:2px solid #a3e635;outline-offset:2px}
section{min-width:0;padding:12px;border:1px solid #ffffff1a;border-radius:14px}
.grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))}
table{width:100%;border-collapse:collapse}
th{color:#94a3b8;font-size:12px;font-weight:normal;text-align:left}
th,td{padding:6px 12px 6px 0;border-bottom:1px solid #ffffff14}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
tfoot td{font-weight:bold;color:#fff}
#tip{position:fixed;z-index:9;pointer-events:none;max-width:240px;padding:4px 8px;border-radius:8px;background:#000;color:#fff;font-size:12px}
#tip:empty{display:none}`;

// Plain browser code. HTML_HELP in dashboardSchema.ts tells the AI about these names.
const HELPERS = `
(() => {
"use strict";
for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection"]) delete window[k];
const tell = (m) => parent.postMessage(m, "*");
addEventListener("error", (e) => tell({ problem: String(e.message) }));
addEventListener("unhandledrejection", (e) => tell({ problem: String(e.reason?.message ?? e.reason) }));
addEventListener("DOMContentLoaded", () =>
    new ResizeObserver(() => tell({ height: document.body.getBoundingClientRect().height })).observe(document.body));
const asDate = (v) => new Date(v);
const money = (n) => n == null ? "–" : Number(n).toLocaleString("en-CA", { style: "currency", currency: CURRENCY });
const monthName = (v) => asDate(v).toLocaleDateString("en-CA", { year: "numeric", month: "short" });
const dayName = (v) => asDate(v).toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" });
const find = (el) => {
    const found = typeof el === "string" ? document.querySelector(el) : el;
    if (!found) throw new Error("No element matches " + el);
    return found;
};
const shown = (v, format) =>
    v == null ? "–"
    : format === "money" ? money(v)
    : format === "month" ? monthName(v)
    : format === "date" ? dayName(v)
    : format === "percent" ? Number(v).toLocaleString("en-CA", { style: "percent", maximumFractionDigits: 1 })
    : typeof v === "number" ? v.toLocaleString("en-CA", { maximumFractionDigits: 2 })
    : String(v);
function table(el, rows, columns) {
    columns ??= Object.keys(rows[0] ?? {}).map((field) => ({ field }));
    const t = document.createElement("table");
    const line = (parent, tag, text) => {
        const tr = parent.insertRow();
        for (const c of columns) {
            const cell = document.createElement(tag);
            cell.textContent = text(c);
            if (rows.some((r) => typeof r[c.field] === "number")) cell.className = "num";
            tr.append(cell);
        }
    };
    line(t.createTHead(), "th", (c) => c.title ?? (c.field[0].toUpperCase() + c.field.slice(1)).replaceAll("_", " "));
    const body = t.createTBody();
    for (const r of rows) line(body, "td", (c) => shown(r[c.field], c.format));
    if (rows.length && columns.some((c) => c.total))
        line(t.createTFoot(), "td", (c) => c.total
            ? shown(rows.reduce((s, r) => s + Math.round((r[c.field] ?? 0) * 100), 0) / 100, c.format)
            : c === columns[0] ? "Total" : "");
    find(el).replaceChildren(rows.length ? t : "Nothing in these dates yet.");
}
const tip = document.createElement("div");
tip.id = "tip";
const views = new WeakMap();
async function chart(el, spec, rows, onClick) {
    el = find(el);
    views.get(el)?.finalize();
    el.replaceChildren();
    el.style.width = "100%";
    const composed = ["facet", "concat", "hconcat", "vconcat", "repeat"].some((k) => k in spec);
    const compiled = vegaLite.compile({
        ...(!composed && { width: "container", height: 200, autosize: { type: "fit-x", contains: "padding" } }),
        ...spec,
        config: { ...CONFIG, ...spec.config, mark: { ...CONFIG.mark, ...(onClick && { cursor: "pointer" }) } },
        // Numbered, because Vega turns dates into its own objects: clicks get the row as given.
        data: { values: rows.map((r, i) => ({ ...r, _row: i })) },
    }).spec;
    const view = new vega.View(vega.parse(compiled), {
        container: el, renderer: "svg", hover: true,
        tooltip: (_h, event, _item, value) => {
            tip.textContent = value == null || value === "" ? ""
                : typeof value === "object"
                  ? Object.entries(value).filter(([k]) => k !== "_row").map(([k, v]) => k + ": " + v).join(" · ")
                  : String(value);
            document.body.append(tip);
            tip.style.left = Math.max(0, Math.min(event.clientX + 12, innerWidth - tip.offsetWidth - 4)) + "px";
            tip.style.top = Math.max(0, event.clientY - tip.offsetHeight - 10) + "px";
        },
    });
    views.set(el, view);
    if (onClick)
        view.addEventListener("click", (_e, item) => {
            const row = rows[item?.datum?._row];
            if (!row) return;
            tip.textContent = "";
            onClick(row);
        });
    await view.runAsync();
    return view;
}
// On window, so a page can still use these names for its own variables.
Object.assign(window, { chart, table, money, monthName, dayName, DATA, COLORS });
})();`;

/** `<` is escaped so no bank description can close the script early. */
const json = (v: unknown) => JSON.stringify(v).replaceAll("<", "\\u003c");

export function pageDocument(
    html: string,
    sources: Record<string, Row[]>,
    currency: string,
    origin: string,
) {
    // Nothing can be fetched or sent; the only outside files are our two chart libraries.
    const files = /\bchart\s*\(|\bvega/i.test(html)
        ? [`${origin}/vendor/vega.min.js`, `${origin}/vendor/vega-lite.min.js`]
        : [];
    const policy = `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${files.join(" ")}; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${STYLE}</style>${files.map((f) => `<script src="${f}"></script>`).join("")}<script>{const DATA=${json(sources)},CURRENCY=${json(currency)},COLORS=${json(COLORS)},CONFIG=${json(CONFIG)};${HELPERS}}</script></head><body>${html}</body></html>`;
}
