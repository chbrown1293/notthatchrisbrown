import { parseCents } from "./core.ts";
import {
    getSetting,
    recategorize,
    setSetting,
    transaction,
    upsertSyncedAccount,
    upsertTransactions,
    type Db,
    type NewTransaction,
} from "./db.ts";
import { decrypt, encrypt } from "./secrets.ts";
import { localDay } from "./today.ts";

// SimpleFIN allows 24 requests a day and recommends at most 45 days per request.
// Two requests per sync, so the daily cap keeps retries under that limit.
const COOLDOWN = "2 hours";
const RETRY_COOLDOWN = "5 minutes"; // when the last sync failed or missed a bank
export const SYNCS_PER_DAY = 11;
const DAYS_PER_REQUEST = 44;
// ponytail: every sync re-reads the whole window, so a bank that was signed out
// for weeks fills itself in. Going 90+ days without a sync leaves a gap (use CSV).
const WINDOW_DAYS = 2 * DAYS_PER_REQUEST;

export type SyncStatus = {
    /** Last successful sync; a failed one keeps the earlier time. */
    at: string | null;
    ok: boolean;
    added: number;
    problems: string[];
};

/** Only ever talk to SimpleFIN, whatever a pasted token decodes to. */
export function checkUrl(raw: string): URL {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error("That doesn't look like a SimpleFIN setup token");
    }
    const ours =
        url.hostname === "simplefin.org" || url.hostname.endsWith(".simplefin.org");
    if (url.protocol !== "https:" || url.port || !ours)
        throw new Error("That token doesn't point to SimpleFIN");
    return url;
}

export async function connect(db: Db, setupToken: string) {
    const claim = checkUrl(
        Buffer.from(setupToken.trim(), "base64").toString("utf8").trim(),
    );
    const res = await fetch(claim, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok)
        throw new Error(
            res.status === 403
                ? "SimpleFIN rejected the token. Each one works once, so create a new one."
                : `SimpleFIN returned an error (${res.status})`,
        );
    const access = (await res.text()).trim();
    checkUrl(access);
    await setSetting(db, "simplefin_access", encrypt(access));
    await db.query("delete from settings where key = 'sync_attempt'");
}

type AccountSet = {
    errors?: unknown[];
    errlist?: { msg?: string }[];
    connections?: { conn_id?: string; name?: string; org_name?: string }[];
    accounts?: {
        id: string;
        name: string;
        conn_id?: string;
        org?: { name?: string; domain?: string };
        currency?: string;
        balance?: string;
        "balance-date"?: number;
        transactions?: {
            id: string;
            posted: number;
            amount: string;
            description?: string;
            pending?: boolean;
        }[];
    }[];
};

/** Bank posting dates are calendar dates sent as UTC. */
const isoDay = (epoch: number) =>
    new Date(epoch * 1000).toISOString().slice(0, 10);

/** Stores one SimpleFIN response. Bad rows are reported, never guessed at. */
export async function applyAccountSet(db: Db, set: AccountSet) {
    const problems = [
        ...(set.errlist ?? []).map((e) => e.msg ?? "Unknown SimpleFIN problem"),
        ...(set.errors ?? []).map((e) =>
            typeof e === "string" ? e : JSON.stringify(e),
        ),
    ];
    let added = 0;
    for (const a of set.accounts ?? []) {
        const conn = set.connections?.find((c) => c.conn_id === a.conn_id);
        const account = await upsertSyncedAccount(db, {
            id: a.id,
            name: a.name,
            institution:
                conn?.org_name ?? conn?.name ?? a.org?.name ?? a.org?.domain ?? "",
            currency: /^[A-Z]{3}$/.test(a.currency ?? "") ? a.currency! : "CAD",
            balanceCents: parseCents(a.balance ?? ""),
            balanceDate: a["balance-date"]
                ? localDay(new Date(a["balance-date"] * 1000))
                : null,
        });
        const good: NewTransaction[] = [];
        for (const t of a.transactions ?? []) {
            if (t.pending || !t.posted) continue;
            const amountCents = parseCents(t.amount);
            if (amountCents === null) {
                problems.push(`${a.name}: skipped a transaction with an unreadable amount`);
                continue;
            }
            good.push({
                externalId: t.id,
                date: isoDay(t.posted),
                amountCents,
                description:
                    (t.description ?? "").replace(/\s+/g, " ").trim().slice(0, 500) ||
                    "(no description)",
            });
        }
        added += await upsertTransactions(db, account, "simplefin", good);
    }
    return { added, problems };
}

/** fetch reports every network failure as a TypeError and keeps the reason in `cause`. */
async function request(url: URL, auth: string, retryMs: number): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fetch(url, {
                headers: { Authorization: `Basic ${auth}` },
                redirect: "error",
                cache: "no-store",
                signal: AbortSignal.timeout(50_000),
            });
        } catch (e) {
            if (!(e instanceof TypeError)) throw e;
            if (attempt === 2) {
                const cause = e.cause as { code?: string; message?: string } | undefined;
                throw new Error(
                    `Couldn't reach SimpleFIN (${cause?.code ?? cause?.message ?? e.message}). Your banks weren't checked.`,
                );
            }
            await new Promise((r) => setTimeout(r, retryMs));
        }
    }
}

/** Shared by the daily cron and the button, limited by an atomic cooldown. */
export async function claimSync(db: Db): Promise<boolean> {
    const { rows } = await db.query(
        // The value counts today's syncs (UTC), as "2026-01-31 4".
        `insert into settings (key, value)
         values ('sync_attempt', (now() at time zone 'utc')::date || ' 1')
         on conflict (key) do update set updated_at = now(), value =
             case when split_part(settings.value, ' ', 1) = (now() at time zone 'utc')::date::text
                 then split_part(settings.value, ' ', 1) || ' ' || split_part(settings.value, ' ', 2)::int + 1
                 else excluded.value end
         where settings.updated_at < now() - case
                 when (select jsonb_array_length(s.value::jsonb -> 'problems')
                       from settings s where s.key = 'sync_status') > 0
                 then interval '${RETRY_COOLDOWN}' else interval '${COOLDOWN}' end
             and settings.value <> (now() at time zone 'utc')::date || ' ${SYNCS_PER_DAY}'
         returning key`,
    );
    return rows.length > 0;
}

export async function sync(db: Db, retryMs = 2000): Promise<SyncStatus | "not-connected" | "too-soon"> {
    const sealed = await getSetting(db, "simplefin_access");
    if (!sealed) return "not-connected";
    if (!(await claimSync(db))) return "too-soon";

    let result: { added: number; problems: string[] };
    let ok = true;
    try {
        const url = checkUrl(decrypt(sealed));
        const auth = Buffer.from(
            `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`,
        ).toString("base64");
        url.username = url.password = "";
        url.pathname = url.pathname.replace(/\/$/, "") + "/accounts";
        const now = Math.floor(Date.now() / 1000);
        const sets: AccountSet[] = [];
        for (let back = WINDOW_DAYS; back > 0; back -= DAYS_PER_REQUEST) {
            const end = back - DAYS_PER_REQUEST;
            url.search =
                `?version=2&start-date=${now - back * 86400}` +
                (end > 0 ? `&end-date=${now - end * 86400}` : "");
            const res = await request(url, auth, retryMs);
            if (res.status === 403)
                throw new Error(
                    "SimpleFIN access was revoked. Connect again with a new token.",
                );
            if (res.status === 402)
                throw new Error("SimpleFIN says your subscription needs payment.");
            if (!res.ok)
                throw new Error(`SimpleFIN returned an error (${res.status})`);
            sets.push(await res.json());
        }
        // All or nothing, oldest first so the newest balances win.
        result = await transaction(async (tx) => {
            let added = 0;
            const problems = new Set<string>();
            for (const set of sets) {
                const r = await applyAccountSet(tx, set);
                added += r.added;
                r.problems.forEach((p) => problems.add(p));
            }
            await recategorize(tx);
            return { added, problems: [...problems] };
        });
    } catch (e) {
        ok = false;
        // Our own messages and network errors only; the access URL is never in them.
        const message = e instanceof Error ? e.message : "Sync failed";
        result = { added: 0, problems: [message.replace(/https?:\/\/\S+/g, "[url]")] };
    }
    const before = await getSetting(db, "sync_status");
    const at = ok
        ? new Date().toISOString()
        : before
          ? (JSON.parse(before) as SyncStatus).at
          : null;
    const status: SyncStatus = { at, ok, ...result };
    await setSetting(db, "sync_status", JSON.stringify(status));
    return status;
}
