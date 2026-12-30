"use client";

import type { Row } from "@/lib/finance/dashboard";
import { pageDocument } from "@/lib/finance/pageFrame";
import { useEffect, useMemo, useRef, useState } from "react";
import { quiet } from "./ui";

type Props = {
    title: string;
    html: string;
    sources: Record<string, Row[]>;
    currency: string;
    /** Sends a problem to the chat. */
    onFix?: (problem: string) => void;
};

export function HtmlBlock({ html, sources, currency, ...rest }: Props) {
    const page = useMemo(
        () => pageDocument(html, sources, currency, globalThis.location?.origin ?? ""),
        [html, sources, currency],
    );
    return <Frame key={page} page={page} {...rest} />;
}

function Frame({ page, title, onFix }: { page: string } & Pick<Props, "title" | "onFix">) {
    const frame = useRef<HTMLIFrameElement>(null);
    const [height, setHeight] = useState(200);
    const [problem, setProblem] = useState("");
    useEffect(() => {
        const listen = (e: MessageEvent) => {
            if (e.source !== frame.current?.contentWindow) return;
            // Only a size and an error text are ever accepted from the page.
            const { height, problem } = Object(e.data);
            if (Number.isFinite(height)) setHeight(Math.min(Math.max(Math.ceil(height), 40), 12_000));
            if (typeof problem === "string") setProblem(problem.slice(0, 300));
        };
        window.addEventListener("message", listen);
        return () => window.removeEventListener("message", listen);
    }, []);
    return (
        <>
            {problem && (
                <div role="alert" className="mb-2 text-sm text-orange-300">
                    <p className="break-words">Something in this block didn&apos;t work: {problem}</p>
                    {onFix && (
                        <button
                            className={`${quiet} mt-2`}
                            onClick={() =>
                                onFix(`The "${title}" block shows this error in the browser: ${problem}. Please fix it.`)
                            }
                        >
                            Ask the AI to fix it
                        </button>
                    )}
                </div>
            )}
            {/* allow-scripts only: the page can't reach this site, its cookies, or open anything. */}
            <iframe
                ref={frame}
                title={title}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                srcDoc={page}
                className="block w-full border-0"
                style={{ height, colorScheme: "dark" }}
            />
        </>
    );
}
