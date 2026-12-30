import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { systemPrompt } from "./chat.ts";
import { chatInput, getChat, listChats, putChat, renameTagInChats, withAsset, type Asset } from "./chats.ts";
import { INCOME, TRANSFER, type Account, type Transaction } from "./core.ts";
import { dashboardInput } from "./dashboardSchema.ts";
import { facts, repeating } from "./facts.ts";

const draft = (name: string, id?: string) =>
    dashboardInput.parse({
        name,
        ...(id && { id }),
        blocks: [{ type: "number", title: "Food", data: { source: "summary", period: { last: 1, unit: "month" }, values: [{ name: "spent", measure: "spending", filters: { tags: ["Groceries"] } }] }, value: "spent" }],
    });

test("chats are saved, updated, listed newest first and reopened exactly", async () => {
    const db = new PGlite();
    await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
    const chat = (text: string, assets: Asset[] = []) =>
        chatInput.parse({ id: randomUUID(), messages: [{ role: "user", content: text }], assets });
    const a = chat("  What did\nI spend? ", [{ key: randomUUID(), draft: draft("One") }]);
    const b = chat("x".repeat(200));
    await putChat(db, a);
    await putChat(db, b);
    await new Promise((r) => setTimeout(r, 20)); // the test database's clock ticks in milliseconds
    a.messages.push({ role: "assistant", content: "$5", lookups: ["summarize"], notes: [{ text: "Paid monthly", saved: false }] });
    await putChat(db, a);
    const list = await listChats(db);
    assert.deepEqual(list.map((c) => [c.title, c.assets]), [["What did I spend?", 1], ["x".repeat(80), 0]]);
    // Exact text, so key order survives too.
    assert.equal(JSON.stringify(await getChat(db, a.id)), JSON.stringify({ id: a.id, messages: a.messages, assets: a.assets }));
    assert.equal(await getChat(db, randomUUID()), null);

    await renameTagInChats(db, "Groceries", "Food shop");
    assert.match(JSON.stringify((await getChat(db, a.id))!.assets), /Food shop/);
    assert.equal(chatInput.safeParse({ ...a, id: "1; drop table chats" }).success, false);
    assert.equal(chatInput.safeParse({ ...a, messages: [{ role: "system", content: "x" }] }).success, false);
});

test("refining a dashboard updates its asset; a different one is added", () => {
    let list = withAsset([], draft("Rent"), "k1");
    list = withAsset(list, draft("Rent"), "k2");
    list = withAsset(list, draft("Food"), "k3");
    assert.deepEqual(list.map((a) => a.key), ["k1", "k3"]);
    list = withAsset(list, draft("Rent", "saved-1"), "k4"); // editing a saved one is separate
    list = withAsset(list, draft("New name", "saved-1"), "k5");
    assert.deepEqual(list.map((a) => [a.key, a.draft.name]), [["k1", "Rent"], ["k3", "Food"], ["k4", "New name"]]);
});

const account = (id: string, kind: "bank" | "credit", hidden = false): Account => ({
    id, name: id, institution: "", kind, currency: "CAD", balanceCents: 100, balanceDate: null, source: "csv", hidden, csvMapping: null,
});
let n = 0;
const t = (accountId: string, date: string, amountCents: number, description: string, category = "Shopping"): Transaction => ({
    id: ++n, accountId, date, amountCents, description, category,
});

test("repeating payments: steady rhythm and amount only", () => {
    const rows = [
        ...["2026-11-19", "2026-12-03", "2026-12-17"].map((d) => t("b", d, 200000, "PAYROLL ACME", INCOME)),
        t("b", "2026-11-02", -150000, "RENT PERSON"), t("b", "2026-11-30", -150000, "RENT PERSON"),
        t("b", "2026-11-02", -1000, "TWICE STORE"), t("b", "2026-12-02", -1100, "TWICE STORE"), // could be chance
        ...["2026-12-01", "2026-12-08", "2026-12-15"].map((d, i) => t("b", d, -1000 * (i + 1), "GROWING SHOP")),
        ...["2026-08-01", "2026-09-01", "2026-10-01"].map((d) => t("b", d, -999, "CANCELLED THING")),
        ...["2026-12-01", "2026-12-08", "2026-12-15"].map((d) => t("b", d, -5000, "CARD PAYMENT", TRANSFER)),
    ];
    assert.deepEqual(
        repeating(rows, "2026-12-30").map((r) => [r.every, r.cents, r.latest.length]),
        [["every two weeks", 200000, 3], ["every month", -150000, 2]],
    );
});

test("the AI starts with coverage dates and flows, without hidden accounts", () => {
    const text = facts(
        [account("mybank", "bank"), account("mycard", "credit"), account("secret", "bank", true)],
        [t("mybank", "2026-12-01", 5000, "PAY", INCOME), t("mybank", "2026-12-02", -2000, "PMT", TRANSFER), t("mycard", "2026-12-02", 2000, "THANKS", TRANSFER), t("secret", "2026-12-03", 77700, "X", INCOME)],
        "CAD",
        "2026-12-30",
    );
    assert.match(text, /mycard: card, credit line or loan.*from 2026-12-02/);
    assert.match(text, /mybank -> mycard: 20\.00/);
    assert.doesNotMatch(text, /secret|777/);
    assert.match(systemPrompt("2026-12-30", "CAD", [], [], "", undefined, text), /mybank -> mycard/);
});
