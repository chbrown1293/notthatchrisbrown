import { z } from "zod";
import { renameTagIn } from "./dashboard.ts";
import { dashboardInput } from "./dashboardSchema.ts";
import type { Db } from "./db.ts";

const message = z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(100_000),
    lookups: z.array(z.string().max(5000)).max(200).optional(),
    error: z.string().max(2000).optional(),
    /** Things the AI offered to remember. */
    notes: z.array(z.object({ text: z.string().max(500), saved: z.boolean() })).max(20).optional(),
});

/** Something made in a chat. Only dashboards for now. */
const asset = z.object({ key: z.uuid(), draft: dashboardInput });

export const chatInput = z.object({
    id: z.uuid(),
    messages: z.array(message).min(1).max(1000),
    assets: z.array(asset).max(100),
});

export type Message = z.infer<typeof message>;
export type Asset = z.infer<typeof asset>;
export type SavedChat = z.infer<typeof chatInput>;
export type ChatSummary = { id: string; title: string; updatedAt: string; assets: number };

/** The first question names the chat. */
export const titleOf = (messages: Message[]) =>
    (messages[0]?.content ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || "Chat";

export async function listChats(db: Db): Promise<ChatSummary[]> {
    const { rows } = await db.query(
        `select id, title, updated_at, json_array_length(assets) as assets
         from chats order by updated_at desc`,
    );
    return rows.map((r) => ({
        id: r.id,
        title: r.title,
        updatedAt: new Date(r.updated_at).toISOString(),
        assets: Number(r.assets),
    }));
}

export async function getChat(db: Db, id: string): Promise<SavedChat | null> {
    const { rows } = await db.query("select id, messages, assets from chats where id = $1", [id]);
    return rows[0] ?? null;
}

export async function putChat(db: Db, chat: SavedChat): Promise<ChatSummary> {
    const { rows } = await db.query(
        `insert into chats (id, title, messages, assets) values ($1, $2, $3, $4)
         on conflict (id) do update
         set messages = excluded.messages, assets = excluded.assets, updated_at = now()
         returning title, updated_at`,
        [chat.id, titleOf(chat.messages), JSON.stringify(chat.messages), JSON.stringify(chat.assets)],
    );
    return {
        id: chat.id,
        title: rows[0].title,
        updatedAt: new Date(rows[0].updated_at).toISOString(),
        assets: chat.assets.length,
    };
}

/** Keeps dashboards inside old chats working after a tag is renamed. */
export async function renameTagInChats(db: Db, from: string, to: string) {
    const { rows } = await db.query("select id, assets from chats where assets::text <> '[]'");
    for (const r of rows)
        await db.query("update chats set assets = $2 where id = $1", [
            r.id,
            JSON.stringify(renameTagIn(r.assets, from, to)),
        ]);
}

/**
 * A dashboard keeps its place in the list while it's being refined. The same saved
 * dashboard, or an unsaved one with the same name, is the same asset.
 */
export function withAsset(assets: Asset[], draft: Asset["draft"], key: string): Asset[] {
    const at = assets.findIndex(({ draft: d }) =>
        draft.id || d.id ? d.id === draft.id : d.name === draft.name,
    );
    return at < 0 ? [...assets, { key, draft }] : assets.map((a, i) => (i === at ? { ...a, draft } : a));
}
