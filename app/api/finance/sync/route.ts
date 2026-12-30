import { pool } from "@/lib/finance/db";
import { secretMatches } from "@/lib/finance/secrets";
import { sync } from "@/lib/finance/simplefin";

export const maxDuration = 120;

// Called once a day by Vercel Cron (see vercel.json).
export async function GET(request: Request) {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!secretMatches(token ?? null, process.env.CRON_SECRET))
        return new Response("Unauthorized", { status: 401 });
    const result = await sync(pool());
    if (typeof result === "string") return Response.json({ result });
    // Details stay in the dashboard; cron logs only need to know if it worked.
    return Response.json(
        { ok: result.ok, added: result.added, problems: result.problems.length },
        { status: result.ok ? 200 : 502 },
    );
}
