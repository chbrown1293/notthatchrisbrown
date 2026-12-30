import pg from "pg";
import {
    categorize,
    guessKind,
    matchTransfers,
    renameStarters,
    tagList,
    UNCATEGORIZED,
    withOccurrence,
    type Account,
    type CsvMapping,
    type CsvRow,
    type Kind,
    type Rule,
    type TagNames,
    type Transaction,
} from "./core.ts";
import { renameTagInChats } from "./chats.ts";
import { renameTagIn } from "./dashboard.ts";
import type { DashboardDraft, SavedDashboard } from "./dashboardSchema.ts";
import { sha256 } from "./secrets.ts";

/** The slice of a Postgres client we use, so tests can pass an in-memory one. */
export type Db = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

const globalForPool = globalThis as { financePool?: pg.Pool };

export function pool() {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    if (!globalForPool.financePool) {
        const p = new pg.Pool({
            connectionString: process.env.DATABASE_URL,
            max: 3,
            idleTimeoutMillis: 5000,
        });
        // Neon drops idle connections; without a listener that would crash the process.
        p.on("error", () => console.error("Idle database connection dropped"));
        globalForPool.financePool = p;
    }
    return globalForPool.financePool;
}

export async function transaction<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    const client = await pool().connect();
    try {
        await client.query("begin");
        const result = await fn(client);
        await client.query("commit");
        client.release();
        return result;
    } catch (e) {
        // Discard the connection: Postgres rolls back when it closes.
        client.release(true);
        throw e;
    }
}

// ── Reads ────────────────────────────────────────────────────────────────────

export async function getAccounts(db: Db): Promise<Account[]> {
    const { rows } = await db.query(
        `select id, name, institution, kind, currency, source, hidden,
                balance_cents::float8 as "balanceCents",
                balance_date::text as "balanceDate",
                csv_mapping as "csvMapping"
         from accounts order by institution, name`,
    );
    return rows;
}

// ponytail: loads everything and filters in JS; fine for tens of thousands of
// rows. Filter by date in SQL if the page ever gets slow.
export async function getTransactions(db: Db): Promise<Transaction[]> {
    const { rows } = await db.query(
        `select t.id::float8 as id, t.account_id as "accountId", t.date::text as date,
                t.amount_cents::float8 as "amountCents", t.description, t.category
         from transactions t join accounts a on a.id = t.account_id
         where not a.hidden
         order by t.date desc, t.id desc`,
    );
    return rows;
}

export async function getRules(db: Db): Promise<Rule[]> {
    return (await db.query("select pattern, category from category_rules")).rows;
}

async function getTagNames(db: Db): Promise<TagNames> {
    return JSON.parse((await getSetting(db, "tag_names")) ?? "{}");
}

export async function getTags(db: Db): Promise<string[]> {
    const names = await getTagNames(db);
    const { rows } = await db.query(
        "select category from transactions union select category from category_rules",
    );
    return tagList(names, rows.map((r) => r.category));
}

export async function getSetting(db: Db, key: string): Promise<string | null> {
    const { rows } = await db.query("select value from settings where key = $1", [
        key,
    ]);
    return rows[0]?.value ?? null;
}

export async function setSetting(db: Db, key: string, value: string) {
    await db.query(
        `insert into settings (key, value) values ($1, $2)
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [key, value],
    );
}

/** Counts tries per address in a 15-minute window. Counting first means parallel guesses can't slip past. */
export async function countLoginAttempt(db: Db, address: string): Promise<number> {
    await db.query(
        "delete from settings where key like 'login:%' and updated_at < now() - interval '15 minutes'",
    );
    const { rows } = await db.query(
        `insert into settings (key, value) values ($1, '1')
         on conflict (key) do update set value = (settings.value::int + 1)::text
         returning value::int as attempts`,
        [`login:${sha256(address)}`],
    );
    return rows[0].attempts;
}

export async function clearLoginAttempts(db: Db, address: string) {
    await db.query("delete from settings where key = $1", [`login:${sha256(address)}`]);
}

// ── Writes ───────────────────────────────────────────────────────────────────

export type NewTransaction = CsvRow & { externalId: string };

/** Adds new rows and refreshes known ones, leaving their category alone. */
export async function upsertTransactions(
    db: Db,
    account: { id: string; kind: Kind },
    source: "simplefin" | "csv",
    incoming: NewTransaction[],
): Promise<number> {
    if (!incoming.length) return 0;
    const rules = await getRules(db);
    // A repeated ID within one statement would make Postgres reject the lot.
    const unique = [...new Map(incoming.map((t) => [t.externalId, t])).values()];
    const { rows } = await db.query(
        `insert into transactions
            (account_id, external_id, source, date, amount_cents, description, category)
         select $1, r.external_id, $2, r.date, r.amount_cents, r.description, r.category
         from jsonb_to_recordset($3::jsonb) as r(
            external_id text, date date, amount_cents bigint, description text, category text)
         on conflict (account_id, external_id) do update set
            date = excluded.date,
            amount_cents = excluded.amount_cents,
            description = excluded.description
         returning (xmax = 0) as inserted`,
        [
            account.id,
            source,
            JSON.stringify(
                unique.map((t) => ({
                    external_id: t.externalId,
                    date: t.date,
                    amount_cents: t.amountCents,
                    description: t.description,
                    category: categorize(
                        t.description,
                        t.amountCents,
                        account.kind,
                        rules,
                    ),
                })),
            ),
        ],
    );
    return rows.filter((r) => r.inserted).length;
}

export async function importCsv(
    db: Db,
    accountId: string,
    mapping: CsvMapping,
    rows: CsvRow[],
) {
    const { rows: found } = await db.query(
        `select a.id, a.kind, a.source,
                least(a.created_at, (select min(date) from transactions
                    where account_id = a.id and source = 'simplefin'))::text as cutoff
         from accounts a where a.id = $1`,
        [accountId],
    );
    const account = found[0];
    if (!account) throw new Error("Unknown account");
    // The bank sync owns everything from its first transaction on.
    const allowed =
        account.source === "simplefin"
            ? rows.filter((r) => r.date < account.cutoff)
            : rows;
    const added = await upsertTransactions(
        db,
        account,
        "csv",
        withOccurrence(allowed).map(({ key, ...r }) => ({
            ...r,
            externalId: `csv:${sha256(key)}`,
        })),
    );
    await db.query("update accounts set csv_mapping = $2 where id = $1", [
        accountId,
        JSON.stringify(mapping),
    ]);
    await recategorize(db);
    return {
        added,
        alreadyThere: allowed.length - added,
        coveredBySync: rows.length - allowed.length,
    };
}

export async function upsertSyncedAccount(
    db: Db,
    a: {
        id: string;
        name: string;
        institution: string;
        currency: string;
        balanceCents: number | null;
        balanceDate: string | null;
    },
): Promise<{ id: string; kind: Kind }> {
    const { rows } = await db.query(
        `insert into accounts
            (id, name, institution, kind, currency, balance_cents, balance_date, source)
         values ($1, $2, $3, $4, $5, $6, $7, 'simplefin')
         on conflict (id) do update set
            name = excluded.name, institution = excluded.institution,
            currency = excluded.currency, balance_cents = excluded.balance_cents,
            balance_date = excluded.balance_date
         returning id, kind`,
        [
            a.id,
            a.name,
            a.institution,
            guessKind(`${a.institution} ${a.name}`),
            a.currency,
            a.balanceCents,
            a.balanceDate,
        ],
    );
    return rows[0];
}

/** Re-applies rules and transfer matching to everything you haven't categorized by hand. */
export async function recategorize(db: Db) {
    const rules = await getRules(db);
    const names = await getTagNames(db);
    const { rows } = await db.query(
        `select t.id::text as id, t.description, t.amount_cents::float8 as amount,
                t.category, t.category_locked as locked, t.date::text as date,
                t.account_id as "accountId", a.kind, a.currency
         from transactions t join accounts a on a.id = t.account_id`,
    );
    const next = rows.map((r) => ({
        ...r,
        amountCents: r.amount,
        old: r.category,
        // Your own choices (locked rows and rules) always win over matching.
        yours:
            r.locked ||
            rules.some((u) => r.description.toUpperCase().includes(u.pattern.toUpperCase())),
        category: r.locked
            ? r.category
            : categorize(r.description, r.amount, r.kind, rules),
    }));
    const transfers = matchTransfers(next);
    const changed = next
        .map((r) => {
            const auto = transfers.get(r.id) ?? r.category;
            return {
                id: r.id,
                old: r.old,
                category: r.yours ? r.category : (names[auto] ?? auto),
            };
        })
        .filter((r) => r.category !== r.old);
    if (!changed.length) return;
    await db.query(
        `update transactions t set category = r.category
         from jsonb_to_recordset($1::jsonb) as r(id bigint, category text)
         where t.id = r.id`,
        [JSON.stringify(changed)],
    );
}

/** Tags one transaction, or with a pattern everything past and future containing it. */
/** Saves rules and applies them. Returns how many transactions got a tag. */
export async function addRules(db: Db, rules: Rule[]) {
    const waiting = async () =>
        Number(
            (await db.query("select count(*) as n from transactions where category = $1", [UNCATEGORIZED]))
                .rows[0].n,
        );
    const before = await waiting();
    for (const r of rules)
        await db.query(
            `insert into category_rules (pattern, category) values ($1, $2)
             on conflict (pattern) do update set category = excluded.category`,
            [r.pattern, r.category],
        );
    await recategorize(db);
    return before - (await waiting());
}

export async function tagTransaction(
    db: Db,
    id: number,
    tag: string,
    pattern: string | null,
) {
    if (pattern !== null) {
        await db.query(
            `insert into category_rules (pattern, category) values ($1, $2)
             on conflict (pattern) do update set category = excluded.category`,
            [pattern, tag],
        );
        await db.query("update transactions set category_locked = false where id = $1", [id]);
        await recategorize(db);
    }
    // With a rule this only touches the row if a more specific rule won.
    await db.query(
        `update transactions set category = $2, category_locked = true
         where id = $1 and ($3 or category <> $2)`,
        [id, tag, pattern === null],
    );
}

export async function renameTag(db: Db, from: string, to: string) {
    await setSetting(
        db,
        "tag_names",
        JSON.stringify(renameStarters(await getTagNames(db), from, to)),
    );
    for (const table of ["transactions", "category_rules"])
        await db.query(`update ${table} set category = $2 where category = $1`, [from, to]);
    await setDashboards(db, renameTagIn(await getDashboards(db), from, to));
    await renameTagInChats(db, from, to);
}

// ── Dashboards ───────────────────────────────────────────────────────────────

// ponytail: one settings row holds them all; move to a table if there are ever hundreds.
export async function getDashboards(db: Db): Promise<SavedDashboard[]> {
    return JSON.parse((await getSetting(db, "dashboards")) ?? "[]");
}

export async function setDashboards(db: Db, list: SavedDashboard[]) {
    await setSetting(db, "dashboards", JSON.stringify(list));
}

/** Adds a dashboard, or replaces the one with its id and keeps the old version for undo. */
export function withDashboard(
    list: SavedDashboard[],
    draft: DashboardDraft,
    newId: string,
): { list: SavedDashboard[]; id: string } {
    const old = list.find((d) => d.id === draft.id);
    if (!old) return { list: [...list, { ...draft, id: newId }], id: newId };
    const next = { ...draft, id: old.id, before: { name: old.name, blocks: old.blocks } };
    return { list: list.map((d) => (d === old ? next : d)), id: old.id };
}

/** Removes a tag and its rules; its transactions go back to automatic tagging. */
export async function deleteTag(db: Db, tag: string) {
    await setSetting(
        db,
        "tag_names",
        JSON.stringify(renameStarters(await getTagNames(db), tag, UNCATEGORIZED)),
    );
    await db.query("delete from category_rules where category = $1", [tag]);
    await db.query("update transactions set category_locked = false where category = $1", [tag]);
    await recategorize(db);
}
