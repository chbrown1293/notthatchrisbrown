import "server-only";

import { Snaptrade, SnaptradeAuth } from "snaptrade-typescript-sdk";
import type { Reader } from "./investments.ts";

/**
 * The only file that touches SnapTrade. It hands out these eight reads and nothing else,
 * so no other code can reach the SDK's trading calls. Null when no key is set.
 */
export function snaptradeReader(): Reader | null {
    const clientId = process.env.SNAPTRADE_CLIENT_ID;
    const consumerKey = process.env.SNAPTRADE_CONSUMER_KEY;
    if (!clientId || !consumerKey) return null;
    const api = new Snaptrade({
        auth: SnaptradeAuth.personalApiKey({ clientId, consumerKey }),
        baseOptions: { timeout: 25_000 },
    });
    const info = api.accountInformation;
    return {
        accounts: async () => (await info.listAllUserAccounts()).data.results,
        connections: async () => (await api.connections.listBrokerageAuthorizations()).data,
        balances: async (accountId) => (await info.getAccountBalancesV2({ accountId })).data,
        positions: async (accountId) => (await info.getAllAccountPositions({ accountId })).data,
        orders: async (accountId) =>
            (await info.getAllAccountOrders({ accountId, state: "all", days: 30 })).data.results,
        transactions: async (accountId) =>
            (await info.getAccountTransactions({ accountId, limit: 100 })).data.data,
        history: async (accountId) => (await info.getAccountBalanceHistory({ accountId })).data,
        quote: async (accountId, symbol) =>
            (await api.trading.getUserAccountQuotes({ accountId, symbols: symbol, useTicker: true })).data,
    };
}
