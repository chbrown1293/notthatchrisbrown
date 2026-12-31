// Run with: npm test
import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import {
    categorize,
    filterTransactions,
    groupTotals,
    guessMapping,
    INCOME,
    mapCsv,
    merchantOf,
    moneyFlow,
    parseCents,
    parseCsv,
    parseDate,
    patternFor,
    splitNet,
    totals,
    TRANSFER,
    UNCATEGORIZED,
} from "./core.ts";
import { loanPayoff } from "./loan.ts";
import { aiConfig, runTool, systemPrompt } from "./chat.ts";
import { applyLookUp, applySuggestions, lookUpPrompt, suggestPrompt, uncategorizedMerchants } from "./suggest.ts";
import {
    addRules,
    countLoginAttempt,
    deleteTag,
    getAccounts,
    getTags,
    getTransactions,
    importCsv,
    recategorize,
    renameTag,
    setSetting,
    tagTransaction,
} from "./db.ts";
import {
    decrypt,
    encrypt,
    hashPassword,
    isOwner,
    passwordMatches,
    secretMatches,
} from "./secrets.ts";
import { applyAccountSet, checkUrl, claimSync, sync, SYNCS_PER_DAY } from "./simplefin.ts";

process.env.FINANCE_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const db = new PGlite();
await db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
beforeEach(async () => {
    await db.exec(
        "truncate accounts, transactions, category_rules, settings restart identity cascade",
    );
});

const epoch = (iso: string) => Date.parse(iso + "T12:00:00Z") / 1000;
const tx = (id: string, date: string, amount: string, description: string) => ({
    id,
    posted: epoch(date),
    amount,
    description,
});
const bankSet = (transactions: ReturnType<typeof tx>[], name = "Chequing") => ({
    errlist: [],
    connections: [{ conn_id: "c1", name: "Royal Bank of Canada" }],
    accounts: [
        { id: "A1", name, conn_id: "c1", currency: "CAD", balance: "100.10", transactions },
    ],
});

test("money parsing", () => {
    const cases: [string, number | null][] = [
        ["$1,234.56", 123456],
        ["(12.00)", -1200],
        ["12.00-", -1200],
        ["−5", -500],
        ["-.5", -50],
        ["0", 0],
        ["1.15", 115],
        ["8.29", 829],
        ["", null],
        ["-", null],
        ["12abc", null],
    ];
    for (const [raw, want] of cases) assert.equal(parseCents(raw), want, raw);
});

test("date parsing", () => {
    assert.equal(parseDate("12/31/2026", false), "2026-12-31");
    assert.equal(parseDate("31/12/2026", true), "2026-12-31");
    assert.equal(parseDate("31/12/2026", false), null);
    assert.equal(parseDate("2026-02-30", false), null);
    assert.equal(parseDate("15 Dec. 2026", false), "2026-12-15");
    assert.equal(parseDate("Dec 5, 2026", false), "2026-12-05");
});

test("CSV: quotes, headers, split columns and bad rows", () => {
    const rows = parseCsv(
        '\uFEFFDate,Description,Debit,Credit\r\n2026-01-02,"SMITH, ""BOB""",10.00,\r\n2026-01-03,PAYROLL,,2000.00\r\nnope,X,1,\r\n2026-01-04,EMPTY,,\r\n\r\n',
    );
    const { rows: good, errors } = mapCsv(rows, guessMapping(rows));
    assert.deepEqual(good, [
        { date: "2026-01-02", description: 'SMITH, "BOB"', amountCents: -1000 },
        { date: "2026-01-03", description: "PAYROLL", amountCents: 200000 },
    ]);
    assert.deepEqual(
        errors.map((e) => [e.line, e.reason]),
        [
            [4, "Unreadable date"],
            [5, "Unreadable amount"],
        ],
    );
});

test("CSV without a header: date, description, out, in, balance", () => {
    const rows = parseCsv("12/20/2026,LOBLAWS,50.25,,900.00\n12/21/2026,PAY,,10.00,910.00");
    const { rows: good, errors } = mapCsv(rows, guessMapping(rows));
    assert.deepEqual(errors, []);
    assert.deepEqual(good.map((r) => r.amountCents), [-5025, 1000]);
});

test("categories", () => {
    const c = (d: string, cents = -100, kind: "bank" | "credit" = "bank") =>
        categorize(d, cents, kind, []);
    assert.equal(c("PAYMENT - THANK YOU / PAIEMENT - MERCI", 5000, "credit"), TRANSFER);
    assert.equal(c("ONLINE BANKING PAYMENT AMEX"), TRANSFER);
    assert.equal(c("AMEX BILL PYMT"), TRANSFER);
    assert.equal(c("ONLINE BANKING TRANSFER - 1234"), TRANSFER);
    assert.equal(c("INTERAC E-TRANSFER TO SAM"), "E-transfers");
    assert.equal(c("ONLINE BANKING PAYMENT HYDRO OTTAWA"), "Utilities & phone");
    assert.equal(c("UBER EATS TORONTO"), "Eating out");
    assert.equal(c("UBER TRIP"), "Transport");
    assert.equal(c("ACME CO", 5000, "bank"), INCOME);
    assert.equal(c("ACME CO", 5000, "credit"), UNCATEGORIZED);
    const rules = [
        { pattern: "uber", category: "Travel" },
        { pattern: "uber eats", category: "Groceries" },
    ];
    assert.equal(categorize("UBER EATS", -1, "bank", rules), "Groceries");
});

test("merchant names", () => {
    assert.equal(merchantOf("TIM HORTONS #1234 OTTAWA ON"), "TIM HORTONS");
    assert.equal(merchantOf("SQ *BLUE BOTTLE 88"), "BLUE BOTTLE");
    assert.equal(merchantOf("7-ELEVEN 123"), "7-ELEVEN");
});

test("paying a card isn't counted as spending; refunds reduce it", () => {
    const t = (amountCents: number, category: string, accountId = "a") => ({
        id: 1, accountId, date: "2026-01-01", amountCents, description: "X", category,
    });
    const all = [
        t(300000, INCOME),
        t(-10000, "Groceries", "card"),
        t(2000, "Groceries", "card"),
        t(-8000, TRANSFER),
        t(8000, TRANSFER, "card"),
    ];
    assert.deepEqual(totals(all), { income: 300000, spending: 8000, net: 292000 });
    assert.deepEqual(
        groupTotals(all, (x) => x.category).map((g) => g.name),
        [INCOME, "Groceries"],
    );
    assert.equal(filterTransactions(all, { accountId: "card" }).length, 3);
});

test("syncing twice adds nothing and keeps your category", async () => {
    const set = bankSet([
        tx("t1", "2026-06-01", "-5.00", "COFFEE"),
        tx("t2", "2026-06-01", "-5.00", "COFFEE"),
    ]);
    assert.equal((await applyAccountSet(db, set)).added, 2);
    await db.query(
        "update transactions set category = 'Travel', category_locked = true where external_id = 't1'",
    );
    set.accounts[0].transactions[1].amount = "-6.00";
    assert.equal((await applyAccountSet(db, set)).added, 0);
    const rows = await getTransactions(db);
    assert.deepEqual(
        rows.map((r) => [r.amountCents, r.category]),
        [
            [-600, "Eating out"],
            [-500, "Travel"],
        ],
    );
    const [account] = await getAccounts(db);
    assert.equal(account.balanceCents, 10010);
    assert.equal(account.institution, "Royal Bank of Canada");
});

test("sync skips pending and unreadable rows, and reports bank problems", async () => {
    const set = {
        ...bankSet([
            { ...tx("p", "2026-06-01", "-1.00", "PENDING"), pending: true } as never,
            tx("bad", "2026-06-01", "oops", "BAD"),
            tx("ok", "2026-06-01", "-1.00", "OK"),
        ]),
        errlist: [{ msg: "Amex needs you to sign in" }],
    };
    const { added, problems } = await applyAccountSet(db, set);
    assert.equal(added, 1);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /sign in/);
});

const mapping = guessMapping([["Date", "Description", "Amount"], ["2026-01-01", "x", "1"]]);

test("overlapping CSV imports don't duplicate, but repeat purchases survive", async () => {
    await db.query(
        "insert into accounts (id, name, kind, currency, source) values ('C', 'Amex', 'credit', 'CAD', 'csv')",
    );
    const coffee = { date: "2026-01-02", description: "COFFEE", amountCents: -500 };
    const lunch = { date: "2026-01-03", description: "LUNCH", amountCents: -1500 };
    assert.equal((await importCsv(db, "C", mapping, [coffee, coffee])).added, 2);
    const again = await importCsv(db, "C", mapping, [coffee, coffee, lunch]);
    assert.deepEqual(again, { added: 1, alreadyThere: 2, coveredBySync: 0 });
    assert.equal((await getTransactions(db)).length, 3);
    assert.deepEqual((await getAccounts(db))[0].csvMapping, mapping);
});

test("CSV only fills in history from before the bank sync", async () => {
    await applyAccountSet(db, bankSet([tx("t1", "2026-06-10", "-5.00", "COFFEE")]));
    const row = (date: string) => ({ date, description: "COFFEE", amountCents: -500 });
    const result = await importCsv(db, "A1", mapping, [
        row("2026-06-09"),
        row("2026-06-10"),
        row("2026-06-11"),
    ]);
    assert.deepEqual(result, { added: 1, alreadyThere: 0, coveredBySync: 2 });
});

test("a new rule updates old rows except hand-set ones", async () => {
    await applyAccountSet(
        db,
        bankSet([
            tx("t1", "2026-06-01", "-5.00", "ZORP 1"),
            tx("t2", "2026-06-02", "-5.00", "ZORP 2"),
        ]),
    );
    await db.query(
        "update transactions set category = 'Cash', category_locked = true where external_id = 't1'",
    );
    await db.query("insert into category_rules values ('ZORP', 'Travel')");
    await recategorize(db);
    assert.deepEqual(
        (await getTransactions(db)).map((r) => r.category),
        ["Travel", "Cash"],
    );
});

test("tags: future transactions, overlaps, renaming and deleting", async () => {
    const add = async (...rows: ReturnType<typeof tx>[]) => {
        await applyAccountSet(db, bankSet(rows));
        await recategorize(db);
    };
    const tagOf = async (description: string) =>
        (await getTransactions(db)).find((t) => t.description === description)!;
    await add(
        tx("1", "2026-06-01", "-5.00", "ZORP HOSTING 1"),
        tx("2", "2026-06-02", "-5.00", "ZORP CAFE"),
        tx("3", "2026-06-03", "-5.00", "SAFEWAY 9"),
        tx("4", "2026-06-04", "-5.00", "ZORP BY HAND"),
    );
    await tagTransaction(db, (await tagOf("ZORP BY HAND")).id, "Gifts", null);
    await tagTransaction(db, (await tagOf("ZORP HOSTING 1")).id, "Web dev", "ZORP");
    await add(tx("5", "2026-07-01", "-5.00", "ZORP HOSTING 2"));
    assert.equal((await tagOf("ZORP HOSTING 2")).category, "Web dev");
    assert.equal((await tagOf("ZORP BY HAND")).category, "Gifts");

    // The longer rule wins, even against a later shorter one.
    await tagTransaction(db, (await tagOf("ZORP CAFE")).id, "Eating out", "ZORP CAFE");
    await add(tx("6", "2026-07-02", "-5.00", "ZORP CAFE 2"));
    assert.equal((await tagOf("ZORP CAFE 2")).category, "Eating out");
    assert.equal((await tagOf("ZORP HOSTING 1")).category, "Web dev");

    // Renames carry over to rules and to automatic tagging.
    await renameTag(db, "Web dev", "Hosting");
    await renameTag(db, "Groceries", "Food");
    await add(
        tx("7", "2026-07-03", "-5.00", "ZORP HOSTING 3"),
        tx("8", "2026-07-04", "-5.00", "SAFEWAY 10"),
    );
    assert.equal((await tagOf("ZORP HOSTING 3")).category, "Hosting");
    assert.equal((await tagOf("SAFEWAY 9")).category, "Food");
    assert.equal((await tagOf("SAFEWAY 10")).category, "Food");
    let tags = await getTags(db);
    assert.ok(tags.includes("Food") && !tags.includes("Groceries"));

    await deleteTag(db, "Hosting");
    await deleteTag(db, "Food");
    await deleteTag(db, "Gifts");
    for (const d of ["ZORP HOSTING 1", "SAFEWAY 9", "ZORP BY HAND"])
        assert.equal((await tagOf(d)).category, UNCATEGORIZED);
    tags = await getTags(db);
    assert.ok(!tags.some((t) => ["Hosting", "Food", "Groceries", "Gifts"].includes(t)));
    assert.ok(tags.includes(INCOME));
});

test("suggested rule text always matches its own transaction", () => {
    for (const d of ["AMZN*MKTP CA 123", "SQ *TIM HORTONS #12", "Zorp   Web  Hosting", "A1"])
        assert.ok(d.toUpperCase().includes(patternFor(d)), d);
});

test("money moved between your own accounts isn't income or spending", async () => {
    await db.query(`insert into accounts (id, name, kind, currency, source) values
        ('TD', 'Chequing', 'bank', 'CAD', 'csv'), ('RBC', 'Day to Day', 'bank', 'CAD', 'csv'),
        ('LOC', 'Credit Line', 'credit', 'CAD', 'csv')`);
    const row = (date: string, description: string, amountCents: number) => ({
        date,
        description,
        amountCents,
    });
    await importCsv(db, "TD", mapping, [
        row("2026-11-12", "Employer PAY", 356018),
        row("2026-11-12", "SEND E-TFR ***67E", -300000),
        row("2026-11-13", "SEND E-TFR ***K5j", -7500), // to someone else
        row("2026-11-12", "LN PYMT *1", -38233),
    ]);
    await importCsv(db, "RBC", mapping, [
        row("2026-11-13", "e-Transfer - Autodeposit ME", 300000),
        row("2026-11-14", "Online Banking loan payment - 1", -8000),
        row("2026-11-30", "e-Transfer sent friend", -7500),
    ]);
    await importCsv(db, "LOC", mapping, [
        row("2026-11-14", "WWW PMT 1", 8000),
        row("2026-11-20", "PAYMENT", 9000), // other side not seen
    ]);
    assert.deepEqual(totals(await getTransactions(db)), {
        income: 356018,
        spending: 7500 + 38233 + 7500,
        net: 356018 - 53233,
    });
    // Left over = cash kept + debt paid down.
    const { cash, debtPaid, cardsPaid } = splitNet(await getTransactions(db), await getAccounts(db));
    assert.equal(cash, 356018 - 300000 - 7500 - 38233 + 300000 - 8000 - 7500);
    assert.equal(debtPaid, 8000);
    assert.equal(cardsPaid, 0);
    // Interest on your own credit line is a cost, not a transfer.
    await importCsv(db, "TD", mapping, [row("2026-12-02", "RBC LOAN PYMT LOAN", -1390)]);
    await importCsv(db, "LOC", mapping, [row("2026-12-01", "INTEREST PAYMENT", 1390)]);
    assert.equal(totals(await getTransactions(db)).spending, 53233 + 1390);
    // Your own rule beats matching.
    await db.query("insert into category_rules values ('AUTODEPOSIT ME', 'Income')");
    await recategorize(db);
    assert.equal(totals(await getTransactions(db)).income, 656018);
});

test("money flow follows pay through both banks and every account balances", () => {
    const accounts = ["td:bank", "rbc:bank", "visa:credit", "amex:credit", "loc:credit"].map((s) => {
        const [id, kind] = s.split(":");
        return {
            id, name: id, institution: "", kind: kind as "bank" | "credit", currency: "CAD",
            balanceCents: null, balanceDate: null, source: "csv" as const, hidden: false, csvMapping: null,
        };
    });
    const day = "2026-06-0";
    const rows = (
        [
            ["td", 1, 500000, INCOME],
            ["td", 1, -38000, "Loan payments"],
            ["td", 2, -300000, TRANSFER], ["rbc", 2, 300000, TRANSFER],
            ["rbc", 3, -5000, TRANSFER], ["td", 3, 5000, TRANSFER],
            ["rbc", 3, -120000, TRANSFER], ["visa", 4, 120000, TRANSFER],
            ["rbc", 3, -25000, TRANSFER], ["amex", 5, 25000, TRANSFER],
            ["loc", 6, -150000, TRANSFER], ["rbc", 6, 150000, TRANSFER],
            ["rbc", 6, -310000, "E-transfers"],
            ["rbc", 7, -777, TRANSFER],
            ["visa", 7, -9900, "Groceries"],
        ] as const
    ).map(([accountId, d, amountCents, category], id) => ({
        id, accountId, date: day + d, amountCents, category, description: "X",
    }));
    const links = moneyFlow(rows, accounts);
    const cents = (from: string, to: string) =>
        links.find((l) => l.from.id === from && l.to.id === to)?.cents;
    assert.equal(cents("in:Income", "bank:td"), 500000);
    assert.equal(cents("bank:td", "spending:Loan payments"), 38000);
    assert.equal(cents("bank:td", "bank:rbc"), 295000); // net of the 50.00 sent back
    assert.equal(cents("bank:rbc", "bank:td"), undefined);
    assert.equal(cents("bank:rbc", "debt:visa"), 120000);
    assert.equal(cents("bank:rbc", "debt:amex"), 25000);
    assert.equal(cents("borrowed:loc", "bank:rbc"), 150000);
    assert.equal(cents("bank:rbc", "unknown:Unmatched transfers out"), 777);
    const sum = (f: (l: (typeof links)[number]) => boolean) =>
        links.filter(f).reduce((s, l) => s + l.cents, 0);
    for (const id of ["bank:td", "bank:rbc"])
        assert.equal(sum((l) => l.to.id === id), sum((l) => l.from.id === id));
    assert.equal(
        sum((l) => l.to.kind === "kept") - sum((l) => l.from.name === "From your balance"),
        splitNet(rows, accounts).cash,
    );
});

test("sync cooldown", async () => {
    assert.equal(await claimSync(db), true);
    assert.equal(await claimSync(db), false);
    await db.query("update settings set updated_at = now() - interval '121 minutes'");
    assert.equal(await claimSync(db), true);
    await setSetting(db, "x", "y");
});

test("a sync that missed a bank can be retried sooner, up to the daily limit", async () => {
    const status = (problems: string[]) =>
        setSetting(db, "sync_status", JSON.stringify({ at: null, ok: true, added: 0, problems }));
    const tryAfter = async (wait: string) => {
        await db.query("update settings set updated_at = now() - $1::interval where key = 'sync_attempt'", [wait]);
        return claimSync(db);
    };
    await db.query("delete from settings where key = 'sync_attempt'");
    assert.equal(await claimSync(db), true);
    await status([]);
    assert.equal(await tryAfter("6 minutes"), false);
    await status(["Bank needs you to sign in"]);
    assert.equal(await tryAfter("4 minutes"), false);
    for (let n = 2; n <= SYNCS_PER_DAY; n++) assert.equal(await tryAfter("6 minutes"), true);
    assert.equal(await tryAfter("6 minutes"), false);
    await db.query("update settings set value = '2020-01-01 11' where key = 'sync_attempt'");
    assert.equal(await tryAfter("6 minutes"), true);
});

test("a failed sync keeps the last successful refresh time", async () => {
    const at = "2026-01-02T03:04:05.000Z";
    await setSetting(db, "simplefin_access", encrypt("https://u:p@evil.example/x"));
    await setSetting(
        db,
        "sync_status",
        JSON.stringify({ at, ok: true, added: 1, problems: [] }),
    );
    const failed = await sync(db);
    assert.ok(typeof failed === "object");
    assert.equal(failed.ok, false);
    assert.equal(failed.at, at);
    assert.equal(failed.problems.length, 1);
});

test("a dropped connection is retried, explained, and doesn't use up the cooldown", async (t) => {
    await setSetting(db, "simplefin_access", encrypt("https://u:p@beta-bridge.simplefin.org/x"));
    const age = (interval: string) =>
        db.query("update settings set updated_at = now() - $1::interval where key = 'sync_attempt'", [interval]);
    await age("3 hours");
    const drop = () => Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }));
    const mock = t.mock.method(globalThis, "fetch", drop);
    const failed = await sync(db, 0);
    assert.ok(typeof failed === "object");
    assert.equal(mock.mock.callCount(), 2);
    assert.match(failed.problems[0], /Couldn't reach SimpleFIN \(ECONNRESET\)/);
    assert.equal(await sync(db, 0), "too-soon");
    await db.query("update settings set updated_at = updated_at - interval '6 minutes' where key = 'sync_attempt'");

    let calls = 0;
    mock.mock.mockImplementation(() =>
        calls++ ? Promise.resolve(Response.json({ accounts: [] })) : drop());
    const recovered = await sync(db, 0);
    assert.ok(typeof recovered === "object");
    // One retry, then the second date range. Saving needs a real pool, which tests don't have.
    assert.equal(calls, 3);
    assert.doesNotMatch(recovered.problems.join(), /reach SimpleFIN/);
});

test("only SimpleFIN addresses are contacted", () => {
    checkUrl("https://u:p@beta-bridge.simplefin.org/simplefin");
    for (const bad of [
        "http://beta-bridge.simplefin.org/x",
        "https://simplefin.org.evil.com/",
        "https://evilsimplefin.org/",
        "https://simplefin.org@evil.com/",
        "https://bridge.simplefin.org:8443/",
        "https://169.254.169.254/",
        "garbage",
    ])
        assert.throws(() => checkUrl(bad), bad);
});

test("encryption round trip, and tampering is detected", () => {
    const sealed = encrypt("https://u:p@x");
    assert.notEqual(sealed, encrypt("https://u:p@x"));
    assert.equal(decrypt(sealed), "https://u:p@x");
    const b = Buffer.from(sealed, "base64");
    b[b.length - 1] ^= 1;
    assert.throws(() => decrypt(b.toString("base64")));
});

test("owner and cron checks fail closed", () => {
    delete process.env.FINANCE_OWNER_EMAIL;
    assert.equal(isOwner(""), false);
    assert.equal(isOwner(undefined), false);
    process.env.FINANCE_OWNER_EMAIL = "Me@Example.com";
    assert.equal(isOwner("me@example.com"), true);
    assert.equal(isOwner("you@example.com"), false);
    assert.equal(isOwner(null), false);
    assert.equal(secretMatches(null, undefined), false);
    assert.equal(secretMatches("", ""), false);
    assert.equal(secretMatches("a", "b"), false);
    assert.equal(secretMatches("a", "a"), true);
});

test("password check", async () => {
    const hash = await hashPassword("correct horse battery");
    assert.notEqual(hash, await hashPassword("correct horse battery"));
    assert.equal(await passwordMatches("correct horse battery", hash), true);
    assert.equal(await passwordMatches("wrong", hash), false);
    for (const bad of [undefined, "", ".", "abc", "abc.def"])
        assert.equal(await passwordMatches("", bad), false);
    assert.equal(await passwordMatches(undefined, hash), false);
});

test("login attempts are counted per address and expire", async () => {
    assert.equal(await countLoginAttempt(db, "1.1.1.1"), 1);
    assert.equal(await countLoginAttempt(db, "1.1.1.1"), 2);
    assert.equal(await countLoginAttempt(db, "2.2.2.2"), 1);
    await db.query("update settings set updated_at = now() - interval '16 minutes'");
    assert.equal(await countLoginAttempt(db, "1.1.1.1"), 1);
});

test("AI provider is chosen by env vars", () => {
    const set = (env: Record<string, string>) => {
        for (const k of ["AI_PROVIDER", "AI_MODEL", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "VERCEL"])
            delete process.env[k];
        Object.assign(process.env, env);
        return aiConfig();
    };
    assert.match(set({}) as string, /AI_PROVIDER/);
    assert.match(set({ AI_PROVIDER: "claude" }) as string, /ANTHROPIC_API_KEY/);
    assert.match(set({ AI_PROVIDER: "ollama", VERCEL: "1" }) as string, /own computer/);
    assert.deepEqual(set({ AI_PROVIDER: "claude", ANTHROPIC_API_KEY: "x" }), {
        provider: "claude",
        model: "claude-opus-5-6",
    });
    assert.deepEqual(set({ AI_PROVIDER: "openai", OPENAI_API_KEY: "x", AI_MODEL: "m" }), {
        provider: "openai",
        model: "m",
    });
});

test("chat lookups give exact totals, leave out hidden accounts and reject bad input", () => {
    const account = (id: string, hidden: boolean) => ({
        id, name: id, institution: "", kind: "bank" as const, currency: "CAD",
        balanceCents: null, balanceDate: null, source: "csv" as const, hidden, csvMapping: null,
    });
    const t = (accountId: string, amountCents: number) => ({
        id: 1, accountId, date: "2026-01-01", amountCents, description: "X", category: "Travel",
    });
    const run = (args: Record<string, unknown>) =>
        runTool("summarize", args, [account("a", false), account("h", true)], [t("a", -1010), t("a", -20), t("h", -5000)], "CAD", ["Travel"]) as {
            totals: { spending: string };
            error?: string;
        };
    assert.equal(run({ group_by: "none" }).totals.spending, "10.30");
    assert.match(run({ from: "January" }).error!, /YYYY-MM-DD/);
    assert.match(run({ category: "Nope" }).error!, /category/);
    assert.match(run({ account: "zzz" }).error!, /No CAD account/);
});

test("chat can follow money between accounts, without hidden ones, and gets your notes", () => {
    const account = (id: string, kind: "bank" | "credit", hidden = false) => ({
        id, name: id, institution: "", kind, currency: "CAD",
        balanceCents: null, balanceDate: null, source: "csv" as const, hidden, csvMapping: null,
    });
    const t = (id: number, accountId: string, amountCents: number, category: string) => ({
        id, accountId, date: "2026-01-02", amountCents, description: "X", category,
    });
    const run = (args: Record<string, unknown>) =>
        runTool(
            "money_flow",
            args,
            [account("rbc", "bank"), account("amex", "credit"), account("secret", "bank", true)],
            [
                t(1, "rbc", 10000, INCOME), t(2, "rbc", -2500, TRANSFER),
                t(3, "amex", 2500, TRANSFER), t(4, "secret", 99900, INCOME),
            ],
            "CAD",
            [],
        ) as { flows: { from: string; to: string; amount: string }[]; error?: string };
    const { flows } = run({ from: "2026-01-01", to: "2026-01-31" });
    assert.ok(flows.some((f) => f.from === "rbc" && f.to === "amex" && f.amount === "25.00"));
    assert.ok(flows.some((f) => f.from === INCOME && f.amount === "100.00"));
    assert.doesNotMatch(JSON.stringify(flows), /secret|999/);
    assert.match(run({ from: "soon" }).error!, /YYYY-MM-DD/);

    assert.match(systemPrompt("2026-01-31", "CAD", [], [], "Paid every two weeks"), /Paid every two weeks/);
    assert.doesNotMatch(systemPrompt("2026-01-31", "CAD", [], [], ""), /What this person says/);
});

test("AI tag suggestions: checked, saved as rules, and used for future imports", async () => {
    const add = async (...rows: ReturnType<typeof tx>[]) => {
        await applyAccountSet(db, bankSet(rows));
        await recategorize(db);
    };
    await add(
        tx("s1", "2026-06-01", "-20.00", "SQ *ZORP TACOS VERNON"),
        tx("s2", "2026-06-02", "-22.00", "SQ *ZORP TACOS VERNON"),
        tx("s3", "2026-06-03", "-9.00", "QUUX HOLDINGS"),
        tx("s4", "2026-06-04", "-7.00", "BLARG 12"),
        tx("s5", "2026-06-05", "-5.00", "NETFLIX BLARG"),
    );
    const all = await getTransactions(db);
    const tags = await getTags(db);
    const merchants = uncategorizedMerchants(all);
    assert.deepEqual(
        merchants.map((m) => [m.merchant, m.count]),
        [["ZORP TACOS VERNON", 2], ["QUUX HOLDINGS", 1], ["BLARG", 1]],
    );
    const { content } = suggestPrompt(merchants, all, await getAccounts(db), tags, [], "");
    assert.match(content, /"Subscriptions": \["NETFLIX BLARG"\]/, "shows how tags are used");

    const checked = applySuggestions(
        merchants,
        [
            { id: 0, tag: "Eating out", match: "zorp tacos", sure: true, reason: "Tacos" },
            { id: 1, tag: "Made up tag", match: "QUUX", sure: true, reason: "" },
            // Would also take Netflix from Subscriptions.
            { id: 2, tag: "Shopping", match: "BLARG", sure: true, reason: "" },
        ],
        tags,
        all,
    );
    assert.deepEqual(
        checked.map((c) => [c.tag, c.match, c.sure]),
        [["Eating out", "ZORP TACOS", true], [null, "QUUX HOLDINGS", false], ["Shopping", "BLARG", false]],
    );
    // A match that isn't in the description is never used.
    assert.equal(
        applySuggestions(merchants, [{ id: 0, tag: "Eating out", match: "PIZZA", sure: true }], tags, all)[0].match,
        "ZORP TACOS VERNON",
    );

    // A web search sends the description only, and what it finds is checked the same way.
    const { system, content: sent } = lookUpPrompt(merchants[0]);
    assert.equal(sent, 'Statement line: "SQ *ZORP TACOS VERNON"');
    assert.ok(!system.includes("22.00"));
    const found = applyLookUp(
        merchants[0],
        { what: "A taco truck", tag: "Eating out", match: "ZORP TACOS", sure: true, source: "https://www.zorp.example/menu?x=1" },
        tags,
        all,
    );
    assert.deepEqual([found.tag, found.reason, found.source], ["Eating out", "A taco truck", "zorp.example"]);
    const nothing = applyLookUp(merchants[1], { what: "Unclear", tag: "unknown", source: "javascript:x" }, tags, all);
    assert.deepEqual([nothing.tag, nothing.reason, nothing.source], [null, "Unclear", undefined]);

    assert.equal(await addRules(db, [{ pattern: "ZORP TACOS", category: "Eating out" }]), 2);
    await add(tx("s6", "2026-07-01", "-30.00", "ZORP TACOS KELOWNA"));
    const later = (await getTransactions(db)).find((t) => t.description === "ZORP TACOS KELOWNA");
    assert.equal(later?.category, "Eating out");
});

test("loan payoff: matches the standard formula, and what paying extra saves", () => {
    const loan = { balance: 20000, annual_rate: 6, payment: 400, frequency: "monthly" };
    // n = -ln(1 - balance × rate / payment) / ln(1 + rate)
    const n = -Math.log(1 - (20000 * 0.005) / 400) / Math.log(1.005);
    const plain = loanPayoff(loan, "2026-01-15").as_is;
    assert.equal(plain.payments_left, Math.ceil(n));
    assert.ok(Math.abs(plain.interest_left - (n * 400 - 20000)) < 2, String(plain.interest_left));
    assert.equal(plain.paid_off_around, "2030-11");

    const extra = loanPayoff({ ...loan, lump_sum: 5000 }, "2026-01-15");
    const m = -Math.log(1 - (15000 * 0.005) / 400) / Math.log(1.005);
    assert.ok(Math.abs(extra.interest_saved! - ((n - m) * 400 - 5000)) < 3);
    const all = loanPayoff({ ...loan, lump_sum: 21000 }, "2026-01-15");
    assert.deepEqual([all.with_extra!.payments_left, all.left_over], [0, 1000]);
    // Going back 2 payments from the balance after 2 payments finds the original loan again.
    const later = { ...loan, balance: 19398.5 }; // 20000 → 19700.00 → 19398.50
    const past = loanPayoff({ ...later, lump_sum: 5000, extra_date: "2025-11-15" }, "2026-01-15");
    assert.ok(Math.abs(past.balance_then! - 20000) < 0.02, String(past.balance_then));
    assert.ok(Math.abs(past.interest_saved! - extra.interest_saved!) < 0.1);
    assert.equal(past.with_extra!.payments_left, extra.with_extra!.payments_left - 2);
    // Waiting saves less, and the total still adds up.
    const wait = loanPayoff({ ...loan, lump_sum: 5000, extra_date: "2026-07-15" }, "2026-01-15");
    assert.ok(wait.interest_saved! < extra.interest_saved!);
    assert.ok(Math.abs(wait.as_is.interest_left - wait.with_extra!.interest_left - wait.interest_saved!) < 0.02);
    assert.throws(() => loanPayoff({ ...loan, lump_sum: 1, extra_date: "2040-01-01" }, "2026-01-15"), /already paid off/);
    assert.throws(() => loanPayoff({ ...loan, payment: 90 }, "2026-01-15"), /never be paid off/);
    assert.throws(() => loanPayoff({ ...loan, frequency: "daily" }, "2026-01-15"), /frequency/);
});

test("paying a shopping card isn't paying down debt", () => {
    const account = (id: string, name: string, kind: "bank" | "credit") => ({
        id, name, kind, institution: "", currency: "CAD", hidden: false,
        balanceCents: 0, balanceDate: null, source: "csv" as const, csvMapping: null,
    });
    const accounts = [account("b", "Chequing", "bank"), account("v", "Visa", "credit"), account("l", "Credit Line", "credit")];
    let id = 1;
    const t = (accountId: string, date: string, amountCents: number, category: string) =>
        ({ id: id++, accountId, date, amountCents, category, description: category });
    const all = [
        t("b", "2026-12-01", 500000, INCOME),
        t("v", "2026-12-02", -80000, "Groceries"),
        t("b", "2026-12-10", -100000, TRANSFER), t("v", "2026-12-11", 100000, TRANSFER),
        // Leaves the bank in December, reaches the credit line in January.
        t("b", "2026-12-31", -60000, TRANSFER), t("l", "2027-01-02", 60000, TRANSFER),
        t("l", "2026-12-05", -25000, TRANSFER), t("b", "2026-12-05", 25000, TRANSFER),
    ];
    const december = all.filter((x) => x.date < "2027");
    const split = splitNet(december, accounts, all);
    assert.deepEqual(split, { cash: 365000, debtPaid: 35000, cardsPaid: 20000 });
    assert.equal(split.cash + split.debtPaid + split.cardsPaid, totals(december).net);
    const answer = runTool("summarize", { from: "2026-12-01", to: "2026-12-31" }, accounts, all, "CAD", []);
    assert.match(JSON.stringify(answer), /"new_purchases":"800.00","payments_received":"1000.00"/);
});
