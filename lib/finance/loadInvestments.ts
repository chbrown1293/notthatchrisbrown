import "server-only";

import { getSetting, pool } from "./db.ts";
import { loadInvestments, parseManual, type ManualHolding } from "./investments.ts";
import { yearOfPrices } from "./prices.ts";
import { snaptradeReader } from "./snaptrade.ts";

/** Live from SnapTrade each time. Nothing it returns is saved. */
export async function currentInvestments() {
    const saved = await getSetting(pool(), "manual_holding");
    const manual: ManualHolding | null = saved ? parseManual(JSON.parse(saved)) : null;
    const reader = snaptradeReader();
    return {
        configured: reader !== null,
        manual,
        data: reader || manual ? await loadInvestments(reader, manual, new Date(), yearOfPrices) : null,
    };
}
