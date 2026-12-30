"use client";

import type { Row } from "@/lib/finance/dashboard";
import { useEffect, useRef, useState } from "react";

const blocked = () => Promise.reject(new Error("Charts can't load anything"));

export function VegaChart({
    title,
    spec,
    rows,
    columns,
    height,
}: {
    title: string;
    spec: Record<string, unknown>;
    rows: Row[];
    columns: string[];
    height?: number;
}) {
    const frame = useRef<HTMLDivElement>(null);
    const [error, setError] = useState("");
    const [tip, setTip] = useState("");

    useEffect(() => {
        let gone = false;
        let clean = () => {};
        (async () => {
            // Loaded here so the main page never downloads the chart library.
            const [{ View }, { expressionInterpreter }, { compileChart }] = await Promise.all([
                import("vega"),
                import("vega-interpreter"),
                import("@/lib/finance/chart"),
            ]);
            if (gone || !frame.current) return;
            const view = new View(compileChart(spec, rows, columns, height).runtime, {
                expr: expressionInterpreter,
                loader: { load: blocked, sanitize: blocked } as never,
                renderer: "svg",
                container: frame.current,
                hover: true,
                tooltip: () => {},
            });
            // Our own tooltip: plain text above the chart that never renders HTML. Listening
            // for clicks too makes it work with a tap, and it stays until the next one.
            for (const type of ["pointermove", "click"])
                view.addEventListener(type, (_event, item) => {
                    const value = (item as { tooltip?: unknown } | null | undefined)?.tooltip;
                    if (value === undefined || value === null) return;
                    setTip(
                        typeof value === "object"
                            ? Object.entries(value)
                                  .map(([k, v]) => `${k}: ${v}`)
                                  .join(" · ")
                            : String(value),
                    );
                });
            clean = () => view.finalize();
            await view.runAsync();
            if (!gone) setError("");
        })().catch((e) => !gone && setError(e instanceof Error ? e.message : "Can't draw this"));
        return () => {
            gone = true;
            clean();
        };
    }, [spec, rows, columns, height]);

    return (
        <>
            <p className="min-h-8 text-xs text-slate-300" aria-live="polite">
                {tip || "Hover over or tap the chart for exact figures."}
            </p>
            {error && (
                <p role="alert" className="text-sm text-orange-300">
                    This chart can&apos;t be drawn: {error}
                </p>
            )}
            <div className="overflow-x-auto">
                <div ref={frame} role="img" aria-label={`${title}. The numbers are listed below.`} className="w-full" />
            </div>
        </>
    );
}
