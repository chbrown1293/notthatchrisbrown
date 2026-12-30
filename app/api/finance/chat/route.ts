import { signedInAsOwner } from "@/lib/auth";
import {
    aiConfig,
    draftDashboard,
    getDashboardTool,
    runTool,
    systemPrompt,
    type Dashboards,
} from "@/lib/finance/chat";
import { dashboardInput } from "@/lib/finance/dashboardSchema";
import { getAccounts, getDashboards, getSetting, getTags, getTransactions, pool } from "@/lib/finance/db";
import { facts } from "@/lib/finance/facts";
import { forChat } from "@/lib/finance/investments";
import { currentInvestments } from "@/lib/finance/loadInvestments";
import { loanPayoff } from "@/lib/finance/loan";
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
    for (const m of Array.isArray(body?.messages) ? body.messages.slice(-39) : [])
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
    const [accounts, everything, tags, about, saved] = await Promise.all([
        getAccounts(db),
        getTransactions(db),
        getTags(db),
        getSetting(db, "about"),
        getDashboards(db),
    ]);
    const currency = body.currency === "USD" ? "USD" : "CAD";

    const context = { accounts, transactions: everything, tags, currency, today: today() };
    const dashboards: Dashboards = {
        saved,
        preview: dashboardInput.safeParse(body.preview).data ?? null,
    };

    // Asked for at most once per question.
    let investments: Promise<string> | undefined;
    const getInvestments = async () => {
        try {
            const { data } = await currentInvestments();
            return JSON.stringify(data ? forChat(data) : { error: "No investments are set up" });
        } catch {
            return JSON.stringify({ error: "Investments couldn't be loaded" });
        }
    };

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
                    system: systemPrompt(
                        today(), currency, everything, tags, about ?? "", dashboards,
                        facts(accounts, everything, currency, today()),
                    ),
                    messages,
                    signal: abort.signal,
                    onText: (text) => send({ type: "text", text }),
                    runTool: (name, args) => {
                        if (name !== "suggest_note") send({ type: "tool", name, args });
                        if (name === "investments") return (investments ??= getInvestments());
                        if (name === "suggest_note") {
                            const note = typeof args.note === "string" ? args.note.trim().slice(0, 500) : "";
                            if (!note) return JSON.stringify({ error: "note is empty" });
                            send({ type: "note", text: note });
                            return JSON.stringify({ shown_to_user: true, saved: false });
                        }
                        if (name === "loan_payoff")
                            try {
                                return JSON.stringify(loanPayoff(args, today()));
                            } catch (e) {
                                return JSON.stringify({ error: (e as Error).message });
                            }
                        if (name === "get_dashboard")
                            return JSON.stringify(getDashboardTool(args.id, dashboards));
                        if (name === "preview_dashboard") {
                            const { draft, result } = draftDashboard(args, context, dashboards);
                            if (draft) {
                                dashboards.preview = draft;
                                send({ type: "preview", preview: draft });
                            }
                            return JSON.stringify(result);
                        }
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
