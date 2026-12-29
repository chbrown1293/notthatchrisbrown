"use server";

import { requireOwner } from "@/lib/auth";
import {
    CATEGORIES,
    mapCsv,
    parseCsv,
    type CsvMapping,
    type Kind,
} from "@/lib/finance/core";
import { importCsv, pool, recategorize, transaction } from "@/lib/finance/db";
import { connect, sync } from "@/lib/finance/simplefin";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";

// Server actions are public endpoints: every one checks the owner and its input.
// Next.js rejects calls whose Origin doesn't match the site.

type Result = { ok: boolean; message: string };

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

export async function setCategory(
    id: number,
    category: string,
    pattern: string | null,
): Promise<Result> {
    await requireOwner();
    try {
        if (!CATEGORIES.includes(category)) throw new Error("Unknown category");
        if (!Number.isSafeInteger(id)) throw new Error("Unknown transaction");
        await transaction(async (db) => {
            await db.query(
                "update transactions set category = $2, category_locked = true where id = $1",
                [id, category],
            );
            if (pattern !== null) {
                const p = text(pattern, 100).toUpperCase();
                if (p.length < 3) throw new Error("Use at least 3 characters for a rule");
                await db.query(
                    `insert into category_rules (pattern, category) values ($1, $2)
                     on conflict (pattern) do update set category = excluded.category`,
                    [p, category],
                );
                await recategorize(db);
            }
        });
        revalidatePath("/finance");
        return { ok: true, message: "Saved." };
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
