import { Dashboard } from "@/components/finance/Dashboard";
import { SignIn } from "@/components/finance/SignIn";
import { signedInAsOwner } from "@/lib/auth";
import { ollamaUrl } from "@/lib/finance/chat";
import {
    getAccounts,
    getRules,
    getSetting,
    getTransactions,
    pool,
} from "@/lib/finance/db";
import type { SyncStatus } from "@/lib/finance/simplefin";
import { today } from "@/lib/finance/today";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export default async function FinancePage({
    searchParams,
}: {
    searchParams: Promise<{ error?: string | string[] }>;
}) {
    if (!(await signedInAsOwner()))
        return <SignIn failed={!!(await searchParams).error} />;

    const db = pool();
    const [accounts, transactions, rules, access, status] = await Promise.all([
        getAccounts(db),
        getTransactions(db),
        getRules(db),
        getSetting(db, "simplefin_access"),
        getSetting(db, "sync_status"),
    ]);
    return (
        <Dashboard
            accounts={accounts}
            transactions={transactions}
            rules={rules}
            connected={access !== null}
            syncStatus={status ? (JSON.parse(status) as SyncStatus) : null}
            today={today()}
            chatEnabled={ollamaUrl() !== null}
        />
    );
}
