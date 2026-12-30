import { Script } from "node:vm";

/** Catches what would certainly fail in the frame, so the AI can fix it first. Runs nothing. */
export function checkPage(html: string) {
    if (/<(link|iframe|object|embed|base|meta)\b|<script[^>]*\bsrc\b|@import/i.test(html))
        throw new Error("The page can't load anything: no link, iframe, meta, @import or script src");
    for (const [, code] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi))
        try {
            new Script(code);
        } catch (e) {
            throw new Error(`Script error: ${e instanceof Error ? e.message : e}`);
        }
}
