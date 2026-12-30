import { z } from "zod";

// What the AI may put in a dashboard. Descriptions are sent to the AI as instructions.

const DATE_GROUPS = ["day", "week", "month", "year"] as const;
const name = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "use lower_snake_case");
const words = z.array(z.string().min(1).max(100)).min(1).max(30);
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");
const format = z
    .enum(["money", "number", "percent"])
    .describe("percent expects a ratio: 0.25 shows as 25%");

const filters = z
    .strictObject({
        tags: words.optional().describe("Exact tag names; matches any of them"),
        not_tags: words.optional(),
        accounts: words.optional().describe("Account names or parts of them"),
        not_accounts: words.optional(),
        merchants: words.optional().describe("Exact merchant names as summarize returns them"),
        not_merchants: words.optional(),
        search: words.optional().describe("Description contains any of these"),
        not_search: words.optional(),
        min_amount: z.number().optional().describe("Smallest size in dollars, ignoring sign"),
        max_amount: z.number().optional(),
        direction: z.enum(["in", "out"]).optional(),
        include_transfers: z
            .boolean()
            .optional()
            .describe("Also count transfers and card payments, which are left out by default"),
    })
    .describe("All given filters must match");

const period = z
    .union([
        z.strictObject({
            last: z.int().min(1).max(400),
            unit: z.enum(DATE_GROUPS),
            complete: z
                .boolean()
                .optional()
                .describe("true leaves out the current unfinished day, week, month or year"),
        }),
        z.strictObject({ from: isoDay, to: isoDay }),
        z.literal("all"),
    ])
    .describe('Prefer moving periods: {"last":1,"unit":"month"} is this month so far');

const summary = z.strictObject({
    source: z.literal("summary"),
    period,
    group_by: z
        .array(z.enum([...DATE_GROUPS, "weekday", "tag", "merchant", "account"]))
        .max(3)
        .optional()
        .describe("One output column per group. At most one of day, week, month, year"),
    values: z
        .array(
            z.strictObject({
                name,
                measure: z
                    .enum([
                        "income",
                        "spending",
                        "net",
                        "count",
                        "average",
                        "largest",
                        "money_in",
                        "money_out",
                        "kept_in_cash",
                        "debt_paid_down",
                    ])
                    .describe(
                        "money_in and money_out include transfers, so use them with an account filter for card payments or borrowing. The rest leave transfers out. count, average and largest include income, so add direction out for purchases. kept_in_cash and debt_paid_down take no filters",
                    ),
                filters: filters.optional(),
                previous: z
                    .boolean()
                    .optional()
                    .describe("Use the matching earlier period instead. Not with date groups"),
                running: z.boolean().optional().describe("Running total; needs a date group"),
            }),
        )
        .min(1)
        .max(12)
        .describe("One output column each, in dollars except count"),
    formulas: z
        .array(z.strictObject({ name, formula: z.string().max(200) }))
        .max(12)
        .optional()
        .describe(
            "Extra columns from + - * / ( ), numbers, value names, earlier formulas, total_<value name> (sum of that column) and days (days in the period). Example: rent / income",
        ),
    top: z
        .strictObject({ count: z.int().min(1).max(50), other: z.boolean().optional() })
        .optional()
        .describe(
            "Keep the biggest entries of the last tag, merchant or account group by the first value; other:true folds the rest into Other",
        ),
    sort: z.strictObject({ by: name, order: z.enum(["asc", "desc"]) }).optional(),
    limit: z.int().min(1).max(500).optional(),
});

const transactions = z
    .strictObject({
        source: z.literal("transactions"),
        period,
        filters: filters.optional(),
        sort: z.enum(["newest", "oldest", "largest"]).optional(),
        limit: z.int().min(1).max(2000).optional().describe("Default 100"),
    })
    .describe(
        "One row per transaction. Columns: date, amount (size in dollars), signed (negative is money out), description, merchant, tag, account",
    );

const accounts = z
    .strictObject({ source: z.literal("accounts") })
    .describe("Latest balances only, no history. Columns: account, institution, type, balance, as_of");

const data = z.discriminatedUnion("source", [summary, transactions, accounts]);

const common = {
    title: z.string().max(120).optional(),
    width: z.enum(["full", "half", "third"]).optional().describe("On wide screens; default full"),
};

const block = z.discriminatedUnion("type", [
    z.strictObject({
        type: z.literal("text"),
        ...common,
        text: z
            .string()
            .min(1)
            .max(4000)
            .describe(
                "Plain text. Never type a figure: write {{value_name}} or {{value_name|percent}} and it stays up to date",
            ),
        data: summary.optional().describe("No group_by. Supplies the {{names}}"),
        written: isoDay.optional().describe("Set by the app; leave out"),
    }),
    z.strictObject({
        type: z.literal("number"),
        ...common,
        data: summary.describe("No group_by"),
        value: name,
        format: format.optional(),
        compare: name.optional().describe("Another value to compare with"),
        compare_label: z.string().max(60).optional().describe('Such as "the same days last month"'),
    }),
    z.strictObject({
        type: z.literal("goal"),
        ...common,
        data: summary.describe("No group_by"),
        value: name,
        target: z.union([z.number().positive(), name]).describe("Dollars, or a value name"),
        kind: z.enum(["limit", "target"]).describe("limit: stay under it. target: reach it"),
    }),
    z.strictObject({
        type: z.literal("chart"),
        ...common,
        data,
        spec: z
            .record(z.string(), z.unknown())
            .describe(
                "Any Vega-Lite v6 spec without data: mark and encoding, or layer, facet, concat, repeat, transform, params. Fields are the data's column names. The app supplies data, width, colours and dark theme",
            ),
        height: z.int().min(80).max(900).optional(),
    }),
    z.strictObject({
        type: z.literal("table"),
        ...common,
        data,
        columns: z
            .array(
                z.strictObject({
                    field: z.string().max(60),
                    title: z.string().max(60).optional(),
                    format: format.optional(),
                }),
            )
            .min(1)
            .max(12)
            .optional()
            .describe("Default: every column"),
    }),
    z.strictObject({
        type: z.literal("money_flow"),
        ...common,
        period,
    }),
]);

export const dashboardInput = z.strictObject({
    id: z.string().max(60).optional().describe("Only when changing a saved dashboard"),
    name: z.string().trim().min(1).max(60),
    blocks: z.array(block).min(1).max(24),
});

export type DashboardDraft = z.infer<typeof dashboardInput>;
export type Block = z.infer<typeof block>;
export type BlockData = z.infer<typeof data>;
export type SummaryData = z.infer<typeof summary>;
export type Filters = z.infer<typeof filters>;
export type Period = z.infer<typeof period>;
export type Format = z.infer<typeof format>;

/** `before` is the version undo goes back to. */
export type SavedDashboard = DashboardDraft & {
    id: string;
    before?: Pick<DashboardDraft, "name" | "blocks">;
};
