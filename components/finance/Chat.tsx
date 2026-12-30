"use client";

import { addNote, deleteChat, openChat, saveChat, saveDashboard } from "@/app/finance/actions";
import { withAsset, type Asset, type ChatSummary, type Message } from "@/lib/finance/chats";
import type { AiConfig } from "@/lib/finance/chat";
import type { Context } from "@/lib/finance/dashboard";
import type { DashboardDraft, SavedDashboard } from "@/lib/finance/dashboardSchema";
import { Plus, Send, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Blocks } from "./Blocks";
import { LocalTime } from "./LocalTime";
import { button, card, field, quiet } from "./ui";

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

const VIEWS = ["Conversation", "Assets", "Past chats"] as const;

export function Chat({
    ai,
    past,
    dashboards,
    context,
    preview,
    onPreview,
    onSaved,
}: {
    ai: AiConfig | string;
    past: ChatSummary[];
    dashboards: SavedDashboard[];
    context: Context;
    preview: DashboardDraft | null;
    onPreview: (d: DashboardDraft | null) => void;
    onSaved: (id: string) => void;
}) {
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState("");
    const [view, setView] = useState<(typeof VIEWS)[number]>("Conversation");
    const [chats, setChats] = useState(past);
    // Set by the first question; until then there's nothing to save.
    const [id, setId] = useState<string | null>(null);
    const [messages, setMessages] = useState<Message[]>([]);
    const [assets, setAssets] = useState<Asset[]>([]);
    const [note, setNote] = useState("");
    const [input, setInput] = useState("");
    const [busy, setBusy] = useState(false);
    const abort = useRef<AbortController | null>(null);
    const end = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (messages.length) end.current?.scrollIntoView({ block: "nearest" });
    }, [messages]);
    useEffect(() => () => abort.current?.abort(), []);

    // "Edit in chat" on the Dashboards tab brings one here.
    const [seen, setSeen] = useState(preview);
    if (preview !== seen) {
        setSeen(preview);
        if (preview) setView("Conversation");
    }

    if (typeof ai === "string")
        return (
            <section className={card}>
                <h2 className="mb-1 font-bold">Chat</h2>
                <p className="text-sm text-slate-400">{ai}</p>
            </section>
        );

    async function keep(chatId: string, messages: Message[], assets: Asset[]) {
        const r = await saveChat({ id: chatId, messages, assets }).catch(() => null);
        if (!r?.chat) return setNote(r?.message ?? "This chat couldn't be saved.");
        const saved = r.chat;
        setNote("");
        setChats((old) => [saved, ...old.filter((c) => c.id !== chatId)]);
    }

    /** An empty chat, or a saved one. */
    function show(chat: { id: string; messages: Message[]; assets: Asset[] } | null) {
        setId(chat?.id ?? null);
        setMessages(chat?.messages ?? []);
        setAssets(chat?.assets ?? []);
        onPreview(null);
        setNote("");
        setSaveError("");
        setView("Conversation");
    }

    async function open(chatId: string) {
        setBusy(true);
        const chat = await openChat(chatId).catch(() => null);
        setBusy(false);
        if (chat) show(chat);
        else setNote("That chat couldn't be opened.");
    }

    async function remove(chat: ChatSummary) {
        if (!confirm(`Delete “${chat.title}”? Dashboards you saved from it stay. This can't be undone.`))
            return;
        const r = await deleteChat(chat.id).catch(() => null);
        if (!r?.ok) return setNote("That chat couldn't be deleted.");
        setChats((old) => old.filter((c) => c.id !== chat.id));
        if (chat.id === id) {
            show(null);
            setView("Past chats");
        }
    }

    async function remember(at: number, which: number) {
        if (!id) return;
        const r = await addNote(messages[at].notes![which].text).catch(() => null);
        if (!r?.ok) return setNote(r?.message ?? "That note couldn't be saved.");
        const next = messages.map((m, i) =>
            i === at
                ? { ...m, notes: m.notes!.map((n, j) => (j === which ? { ...n, saved: true } : n)) }
                : m,
        );
        setMessages(next);
        keep(id, next, assets);
    }

    /** A dashboard that was deleted since can only be saved as a new one. */
    const isSaved = (d: DashboardDraft) => dashboards.some((s) => s.id === d.id);
    const usable = (d: DashboardDraft): DashboardDraft => (isSaved(d) ? d : { ...d, id: undefined });

    async function send(text: string) {
        if (!text.trim() || busy) return;
        const chatId = id ?? crypto.randomUUID();
        let made = assets;
        setId(chatId);
        setView("Conversation");
        const history = [...messages, { role: "user" as const, content: text.trim() }];
        let reply: Message = { role: "assistant", content: "", lookups: [] };
        const update = (change: Partial<Message>) => {
            reply = { ...reply, ...change };
            setMessages([...history, reply]);
        };
        update({});
        setInput("");
        setBusy(true);
        keep(chatId, history, made); // so the question survives a closed tab
        abort.current = new AbortController();
        try {
            const res = await fetch("/api/finance/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: abort.current.signal,
                body: JSON.stringify({
                    currency: context.currency,
                    preview: preview && usable(preview),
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
                    if (e.type === "text") update({ content: reply.content + e.text });
                    else if (e.type === "tool")
                        update({ lookups: [...reply.lookups!, describe(e.name, e.args)] });
                    else if (e.type === "preview") {
                        setSaveError("");
                        onPreview(e.preview);
                        made = withAsset(made, e.preview, crypto.randomUUID());
                        setAssets(made);
                    } else if (e.type === "note")
                        update({ notes: [...(reply.notes ?? []), { text: e.text, saved: false }] });
                    else update({ error: e.text });
                }
            }
        } catch (e) {
            if (!abort.current.signal.aborted)
                update({ error: e instanceof Error ? e.message : "Chat failed" });
        }
        await keep(chatId, [...history, reply], made);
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
        if (r.ok && r.id) {
            // Later edits in this chat then change the saved one instead of adding a copy.
            const next = assets.map((a) =>
                (isSaved(a.draft) ? a.draft.id === draft.id : a.draft.name === draft.name)
                    ? { ...a, draft: { ...draft, id: r.id } }
                    : a,
            );
            setAssets(next);
            if (id) keep(id, messages, next);
            onSaved(r.id);
        }
    }

    return (
        <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
            {VIEWS.map((v) => {
                const count = v === "Assets" ? assets.length : v === "Past chats" ? chats.length : 0;
                return (
                    <button
                        key={v}
                        aria-current={view === v ? "true" : undefined}
                        className={`${quiet} ${view === v ? "bg-white/15 font-bold" : ""}`}
                        onClick={() => setView(v)}
                    >
                        {v}
                        {!!count && ` (${count})`}
                    </button>
                );
            })}
            <button
                className={`${quiet} sm:ml-auto`}
                disabled={busy || (!messages.length && !preview)}
                onClick={() => show(null)}
            >
                <Plus size={16} /> New chat
            </button>
        </div>
        {note && (
            <p role="alert" className="text-sm text-orange-300">
                {note}
            </p>
        )}

        {view === "Past chats" && (
            <section className={card}>
                <h2 className="mb-2 font-bold">Past chats</h2>
                {chats.length ? (
                    <ul className="divide-y divide-white/5 text-sm">
                        {chats.map((c) => (
                            <li key={c.id} className="flex items-center gap-2 py-1">
                                <button
                                    className="min-w-0 flex-1 cursor-pointer rounded-lg p-2 text-left hover:bg-white/10 disabled:cursor-not-allowed"
                                    disabled={busy}
                                    onClick={() => open(c.id)}
                                >
                                    <span className="block truncate">{c.title}</span>
                                    <span className="block text-xs text-slate-400">
                                        <LocalTime at={c.updatedAt} />
                                        {!!c.assets && ` · ${c.assets} asset${c.assets === 1 ? "" : "s"}`}
                                        {c.id === id && " · open now"}
                                    </span>
                                </button>
                                <button
                                    className={quiet}
                                    aria-label={`Delete ${c.title}`}
                                    disabled={busy}
                                    onClick={() => remove(c)}
                                >
                                    <Trash2 size={16} />
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-slate-400">Chats are saved here as you go.</p>
                )}
            </section>
        )}

        {view === "Assets" && (
            <Assets
                key={id}
                assets={assets}
                context={context}
                busy={busy || saving}
                dashboards={dashboards}
                onOpen={onSaved}
                onSave={(d) => save(usable(d))}
                onEdit={(d) => {
                    onPreview(usable(d));
                    setView("Conversation");
                }}
                onRemove={(key) => {
                    const next = assets.filter((a) => a.key !== key);
                    setAssets(next);
                    if (id) keep(id, messages, next);
                }}
            />
        )}

        {/* On wide screens the chat stays in view while the preview scrolls beside it. */}
        <div
            className={
                preview && view === "Conversation"
                    ? "grid items-start gap-4 lg:grid-cols-[minmax(20rem,2fr)_3fr]"
                    : ""
            }
        >
        <section
            hidden={view !== "Conversation"}
            className={`${card} min-w-0 ${preview ? "lg:sticky lg:top-4" : ""}`}
        >
            <h2 className="mb-1 font-bold">Chat</h2>
            <p className="mb-4 text-sm text-slate-400">
                Using {ai.model}: {PROVIDERS[ai.provider]}. It can make mistakes, so check
                important numbers against the dashboard. Chats are saved in your own database.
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
                        {m.notes?.map((n, j) => (
                            <div key={j} className="mt-2 rounded-xl border border-white/15 p-3">
                                <p className="text-xs text-slate-400">
                                    {n.saved ? "Remembered" : "Remember this for every chat?"}
                                </p>
                                <p className="break-words">{n.text}</p>
                                {!n.saved && (
                                    <button
                                        className={`${quiet} mt-2`}
                                        disabled={busy}
                                        onClick={() => remember(i, j)}
                                    >
                                        Remember
                                    </button>
                                )}
                            </div>
                        ))}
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
            {preview && view === "Conversation" && (
                <section aria-label="Dashboard preview" className="min-w-0 space-y-4">
                    <div className="flex flex-wrap items-center gap-2">
                        <h2 className="mr-auto font-bold">
                            {preview.id ? "Editing" : "Preview"}: {preview.name}
                        </h2>
                        <button
                            className={button}
                            disabled={busy || saving}
                            onClick={() => save(usable(preview))}
                        >
                            {saving ? "Saving…" : "Save"}
                        </button>
                        <button
                            className={quiet}
                            disabled={busy || saving}
                            onClick={() => onPreview(null)}
                        >
                            Close
                        </button>
                    </div>
                    <p className="text-sm text-slate-400">
                        Not on your Dashboards tab yet. Ask for changes in the chat, or save it. It also stays in this
                        chat&apos;s Assets.
                    </p>
                    {saveError && (
                        <p role="alert" className="text-sm text-orange-300">
                            {saveError}
                        </p>
                    )}
                    <Blocks
                        blocks={preview.blocks}
                        context={context}
                        onFix={busy ? undefined : send}
                    />
                </section>
            )}
        </div>
        </div>
    );
}

function Assets({
    assets,
    context,
    busy,
    dashboards,
    onOpen,
    onSave,
    onEdit,
    onRemove,
}: {
    assets: Asset[];
    context: Context;
    busy: boolean;
    dashboards: SavedDashboard[];
    onOpen: (id: string) => void;
    onSave: (d: DashboardDraft) => void;
    onEdit: (d: DashboardDraft) => void;
    onRemove: (key: string) => void;
}) {
    const [picked, setPicked] = useState<string | null>(null);
    const shown = assets.find((a) => a.key === picked) ?? assets.at(-1);
    if (!shown)
        return (
            <section className={`${card} text-sm text-slate-400`}>
                Dashboards made in this chat appear here, saved or not. Ask for one in the conversation.
            </section>
        );
    const { draft } = shown;
    const saved = dashboards.find((s) => s.id === draft.id);
    const same = (d: DashboardDraft) => JSON.stringify([d.name, d.blocks]);
    const changed = !saved || same(saved) !== same(draft);
    return (
        <section aria-label="Assets" className="space-y-4">
            {assets.length > 1 && (
                <div className="flex flex-wrap gap-2">
                    {assets.map((a) => (
                        <button
                            key={a.key}
                            aria-current={a === shown ? "true" : undefined}
                            className={`${quiet} ${a === shown ? "bg-white/15 font-bold" : ""}`}
                            onClick={() => setPicked(a.key)}
                        >
                            {a.draft.name}
                        </button>
                    ))}
                </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="mr-auto font-bold">{draft.name}</h2>
                {saved && (
                    <button className={quiet} onClick={() => onOpen(saved.id)}>
                        Open in Dashboards
                    </button>
                )}
                {changed && (
                    <button className={button} disabled={busy} onClick={() => onSave(draft)}>
                        {saved ? "Replace the saved one" : "Save to Dashboards"}
                    </button>
                )}
                <button className={quiet} disabled={busy} onClick={() => onEdit(draft)}>
                    Keep editing
                </button>
                <button className={quiet} disabled={busy} onClick={() => onRemove(shown.key)}>
                    Remove
                </button>
            </div>
            <Blocks key={shown.key} blocks={draft.blocks} context={context} />
        </section>
    );
}
