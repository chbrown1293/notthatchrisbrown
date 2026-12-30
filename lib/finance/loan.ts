import { addDays, isIsoDate } from "./core.ts";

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
    extra_starts?: string;
    balance_then?: number;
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
    const when = args.extra_date ?? today;
    if (typeof when !== "string" || !isIsoDate(when)) throw new Error("extra_date must be YYYY-MM-DD");
    const now = payOff(balance, perPeriod, payment);
    // Regular payments between today and that day; negative when it's in the past.
    const between = Math.round((Date.parse(when) - Date.parse(today)) / 86_400_000 / every.days);
    if (between >= now.payments) throw new Error("The loan is already paid off by extra_date");
    if (between < -2000) throw new Error("extra_date is too long ago");
    let start = balance;
    let paid = 0; // interest from today until a future extra_date
    for (let i = 0; i < between; i++) {
        const charge = cents(start * perPeriod);
        paid = cents(paid + charge);
        start = cents(start + charge - payment);
    }
    for (let i = 0; i > between; i--) start = cents((start + payment) / (1 + perPeriod));

    const show = (r: { payments: number; interest: number }, from: string) => ({
        payments_left: r.payments,
        paid_off_around: addDays(from, Math.round(r.payments * every.days)).slice(0, 7),
        interest_left: r.interest,
    });
    if (!lump && !extra) return { as_is: show(now, today) };
    // Both sides start from the same day, so the difference is only the extra money.
    const without = payOff(start, perPeriod, payment);
    const then = payOff(cents(start - lump), perPeriod, payment + extra);
    const dated = when !== today;
    return {
        as_is: show(now, today),
        with_extra: show(
            // Counted from today: skip payments already made, or add the ones still to come.
            { payments: Math.max(0, then.payments + between), interest: cents(then.interest + paid) },
            today,
        ),
        interest_saved: cents(without.interest - then.interest),
        payments_saved: without.payments - then.payments,
        ...(lump > start && { left_over: cents(lump - start) }),
        ...(dated && { extra_starts: when, balance_then: start }),
        assumes: `The regular payment stays the same, the rate is fixed, and there's no prepayment fee${
            dated ? `. balance_then is worked out from today's balance, assuming every payment ${between < 0 ? "since then was made" : "until then is made"}` : ""
        }${between < 0 ? ". with_extra's interest_left counts from extra_date" : ""}`,
    };
}
