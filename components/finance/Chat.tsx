"use client";

import { saveDashboard } from "@/app/finance/actions";
import type { AiConfig } from "@/lib/finance/chat";
import type { Context } from "@/lib/finance/dashboard";
import type { DashboardDraft } from "@/lib/finance/dashboardSchema";
import { Send, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Blocks } from "./Blocks";
import { button, card, field, quiet } from "./ui";

type Message = {
    role: "user" | "assistant";
    content: string;
    lookups?: string[];
    error?: string;
};

const IDEAS = [
    "Where did my money go last month?",
    "What could I cut to save $300 a month?",
    "Which subscriptions am I paying for?",
    "Make a dashboard of my spending by tag and month",
];

const describe = (name: string, args: Record<string, unknown>) =>
    `${name.replaceAll("_", " ")} ${Object.entries(args)
        .filter(([, v]) => typeof v !== "object")
        .map(([k, v]) => `${k}: ${v}`)
        .join(", ")}`.trim();

const PROVIDERS = {
    claude: "your questions and the transactions it looks up are sent to Anthropic",
    openai: "your questions and the transactions it looks up are sent to OpenAI",
    ollama: "everything stays on this computer",
};

export function Chat({
    ai,
    context,
    preview,
    onPreview,
    onSaved,
}: {
    ai: AiConfig | string;
    context: Context;
    preview: DashboardDraft | null;
    onPreview: (d: DashboardDraft | null) => void;
    onSaved: (id: string) => void;
}) {
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState("");
    const [messages, setMessages] = useState<Message[]>([]);
    const [input, setInput] = useState("");
    const [busy, setBusy] = useState(false);
    const abort = useRef<AbortController | null>(null);
    const end = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (messages.length) end.current?.scrollIntoView({ block: "nearest" });
    }, [messages]);
    useEffect(() => () => abort.current?.abort(), []);

    if (typeof ai === "string")
        return (
            <section className={card}>
                <h2 className="mb-1 font-bold">Chat</h2>
                <p className="text-sm text-slate-400">{ai}</p>
            </section>
        );

    async function send(text: string) {
        if (!text.trim() || busy) return;
        const history = [...messages, { role: "user" as const, content: text.trim() }];
        let reply: Message = { role: "assistant", content: "", lookups: [] };
        const show = (change: Partial<Message>) => {
            reply = { ...reply, ...change };
            setMessages([...history, reply]);
        };
        show({});
        setInput("");
        setBusy(true);
        abort.current = new AbortController();
        try {
            const res = await fetch("/api/finance/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: abort.current.signal,
                body: JSON.stringify({
                    currency: context.currency,
                    preview,
                    messages: history
                        .filter((m) => m.content)
                        .map(({ role, content }) => ({ role, content })),
                }),
            });
            if (!res.ok || !res.body) throw new Error(await res.text());
            const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
            let buffer = "";
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += value;
                const lines = buffer.split("\n");
                buffer = lines.pop()!;
                for (const line of lines) {
                    const e = JSON.parse(line);
                    if (e.type === "text") show({ content: reply.content + e.text });
                    else if (e.type === "tool")
                        show({ lookups: [...reply.lookups!, describe(e.name, e.args)] });
                    else if (e.type === "preview") {
                        setSaveError("");
                        onPreview(e.preview);
                    } else show({ error: e.text });
                }
            }
        } catch (e) {
            if (!abort.current.signal.aborted)
                show({ error: e instanceof Error ? e.message : "Chat failed" });
        }
        setBusy(false);
    }

    async function save(draft: DashboardDraft) {
        setSaving(true);
        const r = await saveDashboard(draft).catch(() => ({
            ok: false,
            message: "Couldn't save. Try again.",
            id: undefined,
        }));
        setSaving(false);
        setSaveError(r.ok ? "" : r.message);
        if (r.ok && r.id) onSaved(r.id);
    }

    return (
        <div className="space-y-4">
        <section className={`${card} flex flex-col`}>
            <h2 className="mb-1 font-bold">Chat</h2>
            <p className="mb-4 text-sm text-slate-400">
                Using {ai.model}: {PROVIDERS[ai.provider]}. It can make mistakes, so check
                important numbers against the dashboard.
            </p>
            <div className="mb-4 max-h-[60vh] space-y-4 overflow-y-auto" aria-live="polite" aria-busy={busy}>
                {messages.map((m, i) => (
                    <div
                        key={i}
                        className={
                            m.role === "user"
                                ? "ml-auto w-fit max-w-[85%] rounded-2xl bg-white/10 px-4 py-2 text-sm"
                                : "max-w-[95%] text-sm"
                        }
                    >
                        {/* Plain text only: model output is never rendered as HTML or links. */}
                        <p className="break-words whitespace-pre-wrap">
                            {m.content.trimStart() ||
                                (busy && i === messages.length - 1 ? "Thinking…" : "")}
                        </p>
                        {!!m.lookups?.length && (
                            <details className="mt-2 text-xs text-slate-400">
                                <summary className="cursor-pointer">
                                    {m.lookups.length} lookup{m.lookups.length === 1 ? "" : "s"}
                                </summary>
                                <ul className="mt-1 space-y-1">
                                    {m.lookups.map((l, j) => (
                                        <li key={j}>{l}</li>
                                    ))}
                                </ul>
                            </details>
                        )}
                        {m.error && (
                            <p role="alert" className="mt-2 text-orange-300">
                                {m.error}
                            </p>
                        )}
                    </div>
                ))}
                {!messages.length && (
                    <div className="flex flex-wrap gap-2">
                        {IDEAS.map((idea) => (
                            <button key={idea} className={quiet} onClick={() => send(idea)}>
                                {idea}
                            </button>
                        ))}
                    </div>
                )}
                <div ref={end} />
            </div>
            <form
                className="flex gap-2"
                onSubmit={(e) => {
                    e.preventDefault();
                    send(input);
                }}
            >
                <input
                    aria-label="Ask about your finances"
                    placeholder="Ask about your finances"
                    maxLength={4000}
                    className={`${field} min-w-0 flex-1`}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                />
                {busy ? (
                    <button
                        type="button"
                        className={quiet}
                        aria-label="Stop"
                        onClick={() => abort.current?.abort()}
                    >
                        <Square size={16} />
                    </button>
                ) : (
                    <button className={button} aria-label="Send" disabled={!input.trim()}>
                        <Send size={16} />
                    </button>
                )}
            </form>
        </section>
            {preview && (
                <section aria-label="Dashboard preview" className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2">
                        <h2 className="mr-auto font-bold">
                            {preview.id ? "Editing" : "Preview"}: {preview.name}
                        </h2>
                        <button
                            className={button}
                            disabled={busy || saving}
                            onClick={() => save(preview)}
                        >
                            {saving ? "Saving…" : "Save"}
                        </button>
                        <button
                            className={quiet}
                            disabled={busy || saving}
                            onClick={() => onPreview(null)}
                        >
                            Discard
                        </button>
                    </div>
                    <p className="text-sm text-slate-400">
                        Not saved yet. Ask for changes above, or save it to your Dashboards tab.
                    </p>
                    {saveError && (
                        <p role="alert" className="text-sm text-orange-300">
                            {saveError}
                        </p>
                    )}
                    <Blocks blocks={preview.blocks} context={context} />
                </section>
            )}
        </div>
    );
}
