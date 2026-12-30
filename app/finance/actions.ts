"use server";

import { requireOwner } from "@/lib/auth";
import {
    FIXED_TAGS,
    mapCsv,
    parseCsv,
    type CsvMapping,
    type Kind,
} from "@/lib/finance/core";
import {
    chatInput,
    getChat,
    putChat,
    type ChatSummary,
    type SavedChat,
} from "@/lib/finance/chats";
import { dashboardInput, type DashboardDraft } from "@/lib/finance/dashboardSchema";
import {
    deleteTag,
    getDashboards,
    getSetting,
    getTags,
    importCsv,
    pool,
    recategorize,
    renameTag,
    setDashboards,
    setSetting,
    tagTransaction,
    transaction,
    withDashboard,
} from "@/lib/finance/db";
import { parseManual } from "@/lib/finance/investments";
import { connect, sync } from "@/lib/finance/simplefin";
import { today } from "@/lib/finance/today";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";

// Server actions are public endpoints: every one checks the owner and its input.
// Next.js rejects calls whose Origin doesn't match the site.

type Result = { ok: boolean; message: string };

const MAX_ABOUT = 6000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const say = (e: unknown): Result => ({
    ok: false,
    message: e instanceof Error ? e.message : "Something went wrong",
});

const text = (v: unknown, max: number) => {
    if (typeof v !== "string" || !v.trim() || v.length > max)
        throw new Error("Please check what you entered");
    return v.trim();
};

const kindOf = (v: unknown): Kind => (v === "credit" ? "credit" : "bank");

export async function syncNow(): Promise<Result> {
    await requireOwner();
    try {
        const r = await sync(pool());
        revalidatePath("/finance");
        if (r === "not-connected")
            return { ok: false, message: "Connect SimpleFIN first." };
        if (r === "too-soon")
            return {
                ok: false,
                message: "Already synced within the last 2 hours. Banks update about once a day.",
            };
        return {
            ok: r.ok,
            message: r.ok
                ? `Synced. ${r.added} new transaction${r.added === 1 ? "" : "s"}.`
                : r.problems.join(" "),
        };
    } catch (e) {
        return say(e);
    }
}

export async function connectSimplefin(token: string): Promise<Result> {
    await requireOwner();
    try {
        await connect(pool(), text(token, 2000));
    } catch (e) {
        return say(e);
    }
    return syncNow();
}

export async function createAccount(
    name: string,
    kind: Kind,
    currency: string,
): Promise<Result & { id?: string }> {
    await requireOwner();
    try {
        if (!["CAD", "USD"].includes(currency)) throw new Error("Unknown currency");
        const id = `csv-${randomUUID()}`;
        await pool().query(
            `insert into accounts (id, name, kind, currency, source)
             values ($1, $2, $3, $4, 'csv')`,
            [id, text(name, 100), kindOf(kind), currency],
        );
        revalidatePath("/finance");
        return { ok: true, message: "Account added.", id };
    } catch (e) {
        return say(e);
    }
}

export async function updateAccount(
    id: string,
    kind: Kind,
    hidden: boolean,
): Promise<Result> {
    await requireOwner();
    try {
        await transaction(async (db) => {
            await db.query("update accounts set kind = $2, hidden = $3 where id = $1", [
                text(id, 300),
                kindOf(kind),
                hidden === true,
            ]);
            await recategorize(db);
        });
        revalidatePath("/finance");
        return { ok: true, message: "Saved." };
    } catch (e) {
        return say(e);
    }
}

export async function importCsvText(
    accountId: string,
    csv: string,
    m: CsvMapping,
): Promise<Result> {
    await requireOwner();
    try {
        const column = (v: unknown) =>
            Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null;
        const mapping: CsvMapping = {
            hasHeader: m.hasHeader === true,
            dayFirst: m.dayFirst === true,
            date: column(m.date) ?? 0,
            description: column(m.description) ?? 1,
            description2: column(m.description2),
            amount: column(m.amount),
            debit: column(m.debit),
            credit: column(m.credit),
            flip: m.flip === true,
        };
        const { rows, errors } = mapCsv(
            parseCsv(text(csv, 4_000_000)),
            mapping,
        );
        if (!rows.length) throw new Error("No readable transactions in that file");
        const r = await transaction((db) =>
            importCsv(db, text(accountId, 300), mapping, rows),
        );
        revalidatePath("/finance");
        const notes = [
            `${r.added} added`,
            r.alreadyThere && `${r.alreadyThere} already there`,
            r.coveredBySync && `${r.coveredBySync} skipped because bank sync covers those dates`,
            errors.length && `${errors.length} unreadable`,
        ].filter(Boolean);
        return { ok: true, message: notes.join(", ") + "." };
    } catch (e) {
        return say(e);
    }
}

/** Background the AI chat gets with every question. Empty clears it. */
export async function saveAbout(about: string): Promise<Result> {
    await requireOwner();
    try {
        if (typeof about !== "string" || about.length > MAX_ABOUT)
            throw new Error(`Keep it under ${MAX_ABOUT.toLocaleString("en-CA")} characters`);
        await setSetting(pool(), "about", about.trim());
        revalidatePath("/finance");
        return { ok: true, message: "Saved. The chat will use it from your next question." };
    } catch (e) {
        return say(e);
    }
}

/** Adds one line to the same notes, after a click in the chat. */
export async function addNote(note: string): Promise<Result> {
    await requireOwner();
    try {
        const line = `- ${text(note, 500).replace(/\s+/g, " ")}`;
        await transaction(async (db) => {
            const about = (await getSetting(db, "about")) ?? "";
            if (about.split("\n").includes(line)) return;
            const next = `${about}\n${line}`.trim();
            if (next.length > MAX_ABOUT)
                throw new Error("Your notes are full. Shorten them in Settings first.");
            await setSetting(db, "about", next);
        });
        revalidatePath("/finance");
        return { ok: true, message: "Saved to your notes." };
    } catch (e) {
        return say(e);
    }
}

export async function saveChat(chat: SavedChat): Promise<Result & { chat?: ChatSummary }> {
    await requireOwner();
    try {
        const checked = chatInput.safeParse(chat);
        if (!checked.success || JSON.stringify(checked.data).length > 3_000_000)
            throw new Error("This chat is too long to save. Start a new one.");
        return { ok: true, message: "Saved.", chat: await putChat(pool(), checked.data) };
    } catch (e) {
        return say(e);
    }
}

export async function openChat(id: string): Promise<SavedChat | null> {
    await requireOwner();
    return typeof id === "string" && UUID.test(id) ? getChat(pool(), id) : null;
}

export async function deleteChat(id: string): Promise<Result> {
    await requireOwner();
    try {
        if (typeof id !== "string" || !UUID.test(id)) throw new Error("That chat no longer exists");
        await pool().query("delete from chats where id = $1", [id]);
        return { ok: true, message: "Chat deleted." };
    } catch (e) {
        return say(e);
    }
}

/** The one holding at a brokerage SnapTrade can't connect. Null removes it. */
export async function saveManualHolding(
    input: Record<string, unknown> | null,
): Promise<Result> {
    await requireOwner();
    try {
        const db = pool();
        if (input === null) {
            await db.query("delete from settings where key = 'manual_holding'");
            return { ok: true, message: "Removed." };
        }
        const holding = parseManual({ ...input, priceDate: today() });
        await setSetting(db, "manual_holding", JSON.stringify(holding));
        return { ok: true, message: "Saved." };
    } catch (e) {
        return say(e);
    }
}

export async function saveDashboard(
    draft: DashboardDraft,
): Promise<Result & { id?: string }> {
    await requireOwner();
    try {
        const checked = dashboardInput.safeParse(draft);
        if (!checked.success || JSON.stringify(checked.data).length > 200_000)
            throw new Error("That dashboard can't be saved. Ask the chat to make it again.");
        const id = await transaction(async (db) => {
            const before = await getDashboards(db);
            if (before.length >= 50 && !before.some((d) => d.id === checked.data.id))
                throw new Error("You have 50 dashboards. Delete one first.");
            const saved = withDashboard(before, checked.data, randomUUID());
            await setDashboards(db, saved.list);
            return saved.id;
        });
        revalidatePath("/finance");
        return { ok: true, message: "Dashboard saved.", id };
    } catch (e) {
        return say(e);
    }
}

export async function changeDashboard(
    id: string,
    change: "undo" | "delete" | "earlier" | "later" | { name: string },
): Promise<Result> {
    await requireOwner();
    try {
        await transaction(async (db) => {
            const list = await getDashboards(db);
            const at = list.findIndex((d) => d.id === id);
            if (at < 0) throw new Error("That dashboard no longer exists");
            const d = list[at];
            if (change === "delete") list.splice(at, 1);
            else if (change === "undo") {
                if (!d.before) throw new Error("There's nothing to undo");
                // Swapping means a second undo brings the change back.
                list[at] = { ...d, ...d.before, before: { name: d.name, blocks: d.blocks } };
            } else if (change === "earlier" || change === "later") {
                const to = at + (change === "earlier" ? -1 : 1);
                if (list[to]) [list[at], list[to]] = [list[to], list[at]];
            } else list[at] = { ...d, name: text(change.name, 60) };
            await setDashboards(db, list);
        });
        revalidatePath("/finance");
        return { ok: true, message: change === "delete" ? "Dashboard deleted." : "Saved." };
    } catch (e) {
        return say(e);
    }
}

const tagName = (v: unknown) => text(v, 40).replace(/\s+/g, " ");
const sameTag = (a: string) => (b: string) => a.toLowerCase() === b.toLowerCase();

/** An existing tag, or a new name to create. */
export async function setTag(
    id: number,
    tag: string,
    pattern: string | null,
): Promise<Result> {
    await requireOwner();
    try {
        if (!Number.isSafeInteger(id)) throw new Error("Unknown transaction");
        const name = tagName(tag);
        const p = pattern === null ? null : text(pattern, 100).toUpperCase();
        if (p !== null && p.length < 3)
            throw new Error("Use at least 3 characters to match on");
        await transaction(async (db) => {
            // "web dev" and "Web Dev" are the same tag.
            const known = (await getTags(db)).find(sameTag(name));
            await tagTransaction(db, id, known ?? name, p);
        });
        revalidatePath("/finance");
        return { ok: true, message: "Saved." };
    } catch (e) {
        return say(e);
    }
}

/** Renames a tag, or deletes it when `to` is null. */
export async function changeTag(from: string, to: string | null): Promise<Result> {
    await requireOwner();
    try {
        await transaction(async (db) => {
            const tags = await getTags(db);
            if (!tags.includes(from) || FIXED_TAGS.includes(from))
                throw new Error("That tag can't be changed");
            if (to === null) return deleteTag(db, from);
            const name = tagName(to);
            if (tags.some((t) => t !== from && sameTag(name)(t)))
                throw new Error(`You already have a tag called ${name}`);
            await renameTag(db, from, name);
        });
        revalidatePath("/finance");
        return { ok: true, message: to === null ? "Tag deleted." : "Tag renamed." };
    } catch (e) {
        return say(e);
    }
}

export async function deleteRule(pattern: string): Promise<Result> {
    await requireOwner();
    try {
        await transaction(async (db) => {
            await db.query("delete from category_rules where pattern = $1", [
                text(pattern, 100),
            ]);
            await recategorize(db);
        });
        revalidatePath("/finance");
        return { ok: true, message: "Rule removed." };
    } catch (e) {
        return say(e);
    }
}
