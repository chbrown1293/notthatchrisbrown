import pg from "pg";
import {
    categorize,
    guessKind,
    withOccurrence,
    type Account,
    type CsvMapping,
    type CsvRow,
    type Kind,
    type Rule,
    type Transaction,
} from "./core.ts";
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

/** Re-applies rules to everything you haven't categorized by hand. */
export async function recategorize(db: Db) {
    const rules = await getRules(db);
    const { rows } = await db.query(
        `select t.id::text as id, t.description, t.amount_cents::float8 as amount,
                t.category, a.kind
         from transactions t join accounts a on a.id = t.account_id
         where not t.category_locked`,
    );
    const changed = rows
        .map((r) => ({
            id: r.id,
            old: r.category,
            category: categorize(r.description, r.amount, r.kind, rules),
        }))
        .filter((r) => r.category !== r.old);
    if (!changed.length) return;
    await db.query(
        `update transactions t set category = r.category
         from jsonb_to_recordset($1::jsonb) as r(id bigint, category text)
         where t.id = r.id`,
        [JSON.stringify(changed)],
    );
}
