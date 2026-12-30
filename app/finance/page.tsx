import { Dashboard } from "@/components/finance/Dashboard";
import { SignIn } from "@/components/finance/SignIn";
import { signedInAsOwner } from "@/lib/auth";
import { aiConfig } from "@/lib/finance/chat";
import {
    getAccounts,
    getRules,
    getDashboards,
    getSetting,
    getTags,
    getTransactions,
    pool,
} from "@/lib/finance/db";
import type { SyncStatus } from "@/lib/finance/simplefin";
import { today } from "@/lib/finance/today";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export default async function FinancePage() {
    if (!(await signedInAsOwner())) return <SignIn />;

    const db = pool();
    const [accounts, transactions, rules, access, status, tags, about, dashboards] = await Promise.all([
        getAccounts(db),
        getTransactions(db),
        getRules(db),
        getSetting(db, "simplefin_access"),
        getSetting(db, "sync_status"),
        getTags(db),
        getSetting(db, "about"),
        getDashboards(db),
    ]);
    return (
        <Dashboard
            accounts={accounts}
            transactions={transactions}
            rules={rules}
            tags={tags}
            about={about ?? ""}
            dashboards={dashboards}
            connected={access !== null}
            syncStatus={status ? (JSON.parse(status) as SyncStatus) : null}
            today={today()}
            ai={aiConfig()}
        />
    );
}
