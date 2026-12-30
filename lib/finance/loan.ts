import { addDays } from "./core.ts";

const EVERY = {
    weekly: { days: 7, rate: 7 / 365 },
    biweekly: { days: 14, rate: 14 / 365 },
    twice_monthly: { days: 365 / 24, rate: 1 / 24 },
    monthly: { days: 365 / 12, rate: 1 / 12 },
};
export const FREQUENCIES = Object.keys(EVERY);

const cents = (n: number) => Math.round(n * 100) / 100;

function payOff(balance: number, perPeriod: number, payment: number) {
    let interest = 0;
    let payments = 0;
    while (balance > 0) {
        const charge = cents(balance * perPeriod);
        if (payment <= charge) throw new Error("The payment doesn't cover the interest, so it would never be paid off");
        interest = cents(interest + charge);
        balance = cents(balance + charge - payment);
        payments++;
    }
    return { payments, interest };
}

type Outcome = { payments_left: number; paid_off_around: string; interest_left: number };
type Payoff = {
    as_is: Outcome;
    with_extra?: Outcome;
    interest_saved?: number;
    payments_saved?: number;
    left_over?: number;
    assumes?: string;
};

/** Pays a simple-interest loan down one payment at a time, with and without paying extra. */
export function loanPayoff(args: Record<string, unknown>, today: string): Payoff {
    const amount = (key: string, max: number, optional = false) => {
        const n = args[key] === undefined && optional ? 0 : Number(args[key]);
        if (!Number.isFinite(n) || n < 0 || n > max || (!optional && !n))
            throw new Error(`${key} must be a number above 0`);
        return n;
    };
    const every = EVERY[args.frequency as keyof typeof EVERY];
    if (!every) throw new Error(`frequency must be one of: ${FREQUENCIES.join(", ")}`);
    const balance = amount("balance", 1e7);
    const perPeriod = (amount("annual_rate", 100) / 100) * every.rate;
    const payment = amount("payment", 1e6);
    if (payment < 1) throw new Error("payment is too small");
    const lump = amount("lump_sum", 1e7, true);
    const extra = amount("extra_per_payment", 1e6, true);
    const show = (r: { payments: number; interest: number }) => ({
        payments_left: r.payments,
        paid_off_around: addDays(today, Math.round(r.payments * every.days)).slice(0, 7),
        interest_left: r.interest,
    });
    const now = payOff(balance, perPeriod, payment);
    if (!lump && !extra) return { as_is: show(now) };
    const then = payOff(cents(balance - lump), perPeriod, payment + extra);
    return {
        as_is: show(now),
        with_extra: show(then),
        interest_saved: cents(now.interest - then.interest),
        payments_saved: now.payments - then.payments,
        ...(lump > balance && { left_over: cents(lump - balance) }),
        assumes: "The regular payment stays the same, the rate is fixed, and there's no prepayment fee",
    };
}
