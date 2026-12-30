import { signedInAsOwner } from "@/lib/auth";
import { aiConfig, runTool, systemPrompt } from "@/lib/finance/chat";
import { getAccounts, getSetting, getTags, getTransactions, pool } from "@/lib/finance/db";
import { answer, explain, type ChatMessage } from "@/lib/finance/providers";
import { today } from "@/lib/finance/today";

export const maxDuration = 300;

export async function POST(request: Request) {
    const origin = request.headers.get("origin");
    if (
        !origin ||
        !URL.canParse(origin) ||
        new URL(origin).host !== request.headers.get("host")
    )
        return new Response("Forbidden", { status: 403 });
    if (!(await signedInAsOwner()))
        return new Response("Unauthorized", { status: 401 });
    const config = aiConfig();
    if (typeof config === "string") return new Response(config, { status: 503 });

    const body = await request.json().catch(() => null);
    const messages: ChatMessage[] = [];
    for (const m of Array.isArray(body?.messages) ? body.messages.slice(-19) : [])
        if (
            (m?.role === "user" || m?.role === "assistant") &&
            typeof m.content === "string" &&
            m.content.trim()
        )
            messages.push({ role: m.role, content: m.content.slice(0, 8000) });
    // Trimming can leave an answer first; every provider wants a question first.
    while (messages[0]?.role === "assistant") messages.shift();
    if (messages.at(-1)?.role !== "user")
        return new Response("Bad request", { status: 400 });

    const db = pool();
    const [accounts, everything, tags, about] = await Promise.all([
        getAccounts(db),
        getTransactions(db),
        getTags(db),
        getSetting(db, "about"),
    ]);
    const currency = body.currency === "USD" ? "USD" : "CAD";

    const encoder = new TextEncoder();
    const abort = new AbortController();
    const stream = new ReadableStream({
        async start(controller) {
            const send = (event: object) => {
                if (!abort.signal.aborted)
                    controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
            };
            try {
                await answer(config, {
                    system: systemPrompt(today(), currency, everything, tags, about ?? ""),
                    messages,
                    signal: abort.signal,
                    onText: (text) => send({ type: "text", text }),
                    runTool: (name, args) => {
                        send({ type: "tool", name, args });
                        return JSON.stringify(
                            runTool(name, args, accounts, everything, currency, tags),
                        );
                    },
                });
            } catch (e) {
                if (!abort.signal.aborted) send({ type: "error", text: explain(e) });
            }
            if (!abort.signal.aborted) controller.close();
        },
        cancel: () => abort.abort(),
    });
    return new Response(stream, {
        headers: {
            "Content-Type": "application/x-ndjson",
            "Cache-Control": "no-store",
        },
    });
}
