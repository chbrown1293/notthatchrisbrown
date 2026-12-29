import { signedInAsOwner } from "@/lib/auth";
import {
    ollamaModel,
    ollamaUrl,
    runTool,
    systemPrompt,
    TOOLS,
} from "@/lib/finance/chat";
import { getAccounts, getTransactions, pool } from "@/lib/finance/db";
import { today } from "@/lib/finance/today";

const MAX_ROUNDS = 8;

type ToolCall = {
    function: { name: string; arguments?: Record<string, unknown> };
};
type Message = {
    role: string;
    content: string;
    thinking?: string;
    tool_calls?: ToolCall[];
    tool_name?: string;
};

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
    const base = ollamaUrl();
    if (!base) return new Response("Chat only runs on your Mac", { status: 404 });

    const body = await request.json().catch(() => null);
    const history: Message[] = [];
    for (const m of Array.isArray(body?.messages) ? body.messages.slice(-20) : [])
        if (
            (m?.role === "user" || m?.role === "assistant") &&
            typeof m.content === "string"
        )
            history.push({ role: m.role, content: m.content.slice(0, 8000) });
    if (history.at(-1)?.role !== "user")
        return new Response("Bad request", { status: 400 });

    const db = pool();
    const [accounts, everything] = await Promise.all([
        getAccounts(db),
        getTransactions(db),
    ]);
    const currency = body.currency === "USD" ? "USD" : "CAD";
    const messages: Message[] = [
        { role: "system", content: systemPrompt(today(), currency, everything) },
        ...history,
    ];

    const encoder = new TextEncoder();
    const abort = new AbortController();
    const stream = new ReadableStream({
        async start(controller) {
            const send = (event: object) =>
                controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
            try {
                for (let round = 0; ; round++) {
                    const reply = await ask(base, messages, round < MAX_ROUNDS, abort.signal, (text) =>
                        send({ type: "text", text }),
                    );
                    messages.push(reply);
                    if (!reply.tool_calls?.length) break;
                    if (round >= MAX_ROUNDS) throw new Error("It took too many lookups. Try a narrower question.");
                    for (const call of reply.tool_calls) {
                        const { name, arguments: args = {} } = call.function;
                        send({ type: "tool", name, args });
                        messages.push({
                            role: "tool",
                            tool_name: name,
                            content: JSON.stringify(
                                runTool(name, args, accounts, everything, currency),
                            ),
                        });
                    }
                }
            } catch (e) {
                if (!abort.signal.aborted)
                    send({
                        type: "error",
                        text:
                            e instanceof TypeError
                                ? `Can't reach Ollama. Open the Ollama app, then run: ollama pull ${ollamaModel()}`
                                : e instanceof Error
                                  ? e.message
                                  : "Chat failed",
                    });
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

/** One model turn. Ollama streams newline-separated JSON chunks. */
async function ask(
    base: string,
    messages: Message[],
    withTools: boolean,
    signal: AbortSignal,
    onText: (text: string) => void,
): Promise<Message> {
    const res = await fetch(`${base}/api/chat`, {
        method: "POST",
        signal,
        body: JSON.stringify({
            model: ollamaModel(),
            messages,
            stream: true,
            think: true,
            ...(withTools && { tools: TOOLS }),
            // The default context is too small for tool results and gets cut silently.
            options: { num_ctx: 16384, temperature: 0.2 },
        }),
    });
    if (!res.ok || !res.body) {
        const detail = await res.json().catch(() => null);
        throw new Error(
            res.status === 404
                ? `Model not installed. Run: ollama pull ${ollamaModel()}`
                : `Ollama error: ${detail?.error ?? res.status}`,
        );
    }
    const reply: Message = { role: "assistant", content: "", thinking: "", tool_calls: [] };
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        for (const line of lines) {
            if (!line.trim()) continue;
            const data = JSON.parse(line);
            if (data.error) throw new Error(`Ollama error: ${data.error}`);
            const m = data.message ?? {};
            if (m.thinking) reply.thinking += m.thinking;
            if (m.tool_calls) reply.tool_calls!.push(...m.tool_calls);
            if (m.content) {
                reply.content += m.content;
                onText(m.content);
            }
        }
    }
    return reply;
}
