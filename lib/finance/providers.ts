import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import OpenAI from "openai";
import { toResponseInputItems } from "openai/lib/responses/ResponseInputItems";
import { ollamaUrl, TOOLS, type AiConfig, type Tool } from "./chat.ts";

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type Turn = {
    model: string;
    system: string;
    messages: ChatMessage[];
    signal: AbortSignal;
    /** The chat's tools unless given. */
    tools?: Tool[];
    /** Lets the AI search the web, at most this many times. Each search costs about a cent. */
    searches?: number;
    onText: (text: string) => void;
    /** Runs one lookup and returns its JSON. Validates its own input. */
    runTool: (name: string, args: Record<string, unknown>) => string | Promise<string>;
};

const MAX_ROUNDS = 8;
const MAX_TOKENS = 16000;

class ChatError extends Error {}
const tooMany = () =>
    new ChatError("That took too many lookups. Try a narrower question.");
const cutOff = () => new ChatError("The answer was cut off. Try a narrower question.");
const declined = () => new ChatError("The AI declined to answer that.");

async function claude(t: Turn) {
    const client = new Anthropic();
    // Haiku has no server-side fallback model.
    const fallback = !t.model.includes("haiku");
    const runner = client.beta.messages.toolRunner(
        {
            model: t.model,
            max_tokens: MAX_TOKENS,
            max_iterations: MAX_ROUNDS + 1,
            system: t.system,
            messages: t.messages,
            output_config: { effort: "medium" },
            cache_control: { type: "ephemeral" },
            // Send the conversation each time instead of having the API keep it.
            thread: false,
            stream: true,
            // If a safety filter wrongly declines, let another Claude model answer.
            ...(fallback && {
                betas: ["server-side-fallback-2026-07-01" as const],
                fallbacks: "default" as const,
            }),
            tools: [
                ...(t.tools ?? TOOLS).map((tool) =>
                    betaTool({
                        name: tool.name,
                        description: tool.description,
                        inputSchema: tool.parameters,
                        run: (args) =>
                            t.runTool(tool.name, (args ?? {}) as Record<string, unknown>),
                    }),
                ),
                ...(t.searches
                    ? [
                          {
                              type: "web_search_20260318" as const,
                              name: "web_search" as const,
                              max_uses: t.searches,
                              allowed_callers: ["direct" as const],
                          },
                      ]
                    : []),
            ],
        },
        { signal: t.signal },
    );
    let stop: string | null = null;
    for await (const stream of runner) {
        stream.on("text", t.onText);
        stop = (await stream.finalMessage()).stop_reason;
    }
    if (stop === "tool_use") throw tooMany();
    if (stop === "refusal") throw declined();
    if (stop === "max_tokens") throw cutOff();
}

async function openai(t: Turn) {
    const client = new OpenAI();
    const input: OpenAI.Responses.ResponseInputItem[] = [...t.messages];
    for (let round = 0; round <= MAX_ROUNDS; round++) {
        const stream = client.responses.stream(
            {
                model: t.model,
                instructions: t.system,
                input,
                max_output_tokens: MAX_TOKENS,
                // Don't keep the conversation on OpenAI's side; carry reasoning ourselves.
                store: false,
                include: ["reasoning.encrypted_content"],
                tools: [
                    ...(t.tools ?? TOOLS).map((tool) => ({
                        type: "function" as const,
                        ...tool,
                        strict: false,
                    })),
                    ...(t.searches ? [{ type: "web_search" as const }] : []),
                ],
                ...(t.searches && { max_tool_calls: t.searches }),
            },
            { signal: t.signal },
        );
        stream.on("response.output_text.delta", (e) => t.onText(e.delta));
        const response = await stream.finalResponse();
        if (response.status === "incomplete")
            throw response.incomplete_details?.reason === "content_filter"
                ? declined()
                : cutOff();
        if (response.status !== "completed") throw new ChatError("OpenAI couldn't answer.");
        const calls = response.output.filter((o) => o.type === "function_call");
        if (!calls.length) return;
        input.push(
            ...toResponseInputItems(response.output),
            ...(await Promise.all(
                calls.map(async (call) => ({
                    type: "function_call_output" as const,
                    call_id: call.call_id,
                    output: await runJson(t, call.name, call.arguments),
                })),
            )),
        );
    }
    throw tooMany();
}

function runJson(t: Turn, name: string, json: string) {
    let args;
    try {
        args = JSON.parse(json || "{}");
    } catch {
        return JSON.stringify({ error: "Arguments were not valid JSON" });
    }
    return t.runTool(name, args && typeof args === "object" ? args : {});
}

type OllamaMessage = {
    role: string;
    content: string;
    thinking?: string;
    tool_calls?: { function: { name: string; arguments?: Record<string, unknown> } }[];
    tool_name?: string;
};

async function ollama(t: Turn) {
    if (t.searches) throw new ChatError("Searching the web needs Claude or OpenAI.");
    const messages: OllamaMessage[] = [
        { role: "system", content: t.system },
        ...t.messages,
    ];
    for (let round = 0; round <= MAX_ROUNDS; round++) {
        const res = await fetch(new URL("/api/chat", ollamaUrl()), {
            method: "POST",
            signal: t.signal,
            body: JSON.stringify({
                model: t.model,
                messages,
                stream: true,
                think: true,
                tools: (t.tools ?? TOOLS).map((tool) => ({ type: "function", function: tool })),
                // The default context is too small for tool results and gets cut silently.
                options: { num_ctx: 16384, temperature: 0.2 },
            }),
        }).catch((e) => {
            if (t.signal.aborted) throw e;
            throw new ChatError("Can't reach Ollama. Is the Ollama app open?");
        });
        if (res.status === 404)
            throw new ChatError(`Model not installed. Run: ollama pull ${t.model}`);
        if (!res.ok || !res.body) throw new ChatError(`Ollama error ${res.status}`);

        const reply = { role: "assistant", content: "", thinking: "" } as OllamaMessage;
        const calls: NonNullable<OllamaMessage["tool_calls"]> = [];
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            buffer += decoder.decode(chunk, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop()!;
            for (const line of lines.filter((l) => l.trim())) {
                const data = JSON.parse(line);
                if (data.error) throw new ChatError(`Ollama error: ${data.error}`);
                reply.thinking += data.message?.thinking ?? "";
                calls.push(...(data.message?.tool_calls ?? []));
                if (data.message?.content) {
                    reply.content += data.message.content;
                    t.onText(data.message.content);
                }
            }
        }
        if (!calls.length) return;
        messages.push(
            { ...reply, tool_calls: calls },
            ...(await Promise.all(
                calls.map(async ({ function: f }) => ({
                    role: "tool",
                    tool_name: f.name,
                    content: await t.runTool(f.name, f.arguments ?? {}),
                })),
            )),
        );
    }
    throw tooMany();
}

export async function answer(config: AiConfig, turn: Omit<Turn, "model">) {
    await { claude, openai, ollama }[config.provider]({ ...turn, model: config.model });
}

/** Safe to show: provider errors can echo parts of a key, so only the cause is kept. */
export function explain(e: unknown, searching = false): string {
    if (e instanceof ChatError) return e.message;
    if (e instanceof Anthropic.APIConnectionError || e instanceof OpenAI.APIConnectionError)
        return "Can't reach the AI service. Try again.";
    if (e instanceof Anthropic.APIError || e instanceof OpenAI.APIError) {
        console.error("AI request failed:", e.status, e.name);
        if (e.status === 401 || e.status === 403) return "The AI key was rejected.";
        if (e.status === 404) return "That AI model isn't available. Check AI_MODEL.";
        if (e.status === 429)
            return "The AI service is rate limited or out of credit. Check your billing.";
        if (e.status === 400 && searching)
            return "The AI service rejected the search. Check your credit balance, and that web search is turned on for your AI account.";
        if (e.status === 400)
            return "The AI service rejected the request. Check your credit balance and AI_MODEL.";
        return "The AI service had a problem. Try again.";
    }
    console.error("Chat failed:", e instanceof Error ? e.name : "unknown");
    return "Chat failed. Try again.";
}
