import { signedInAsOwner } from "@/lib/auth";
import { currentInvestments } from "@/lib/finance/loadInvestments";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET() {
    const headers = { "Cache-Control": "no-store" };
    if (!(await signedInAsOwner()))
        return new Response("Unauthorized", { status: 401, headers });
    try {
        return Response.json(await currentInvestments(), { headers });
    } catch (e) {
        // The name only: messages can hold request details.
        console.error("Investments failed:", e instanceof Error ? e.name : "unknown");
        return new Response("Investments couldn't be loaded", { status: 500, headers });
    }
}
