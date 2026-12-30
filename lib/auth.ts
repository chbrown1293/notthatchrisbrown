import { countLoginAttempt, clearLoginAttempts, pool } from "@/lib/finance/db";
import { isOwner, passwordMatches, sha256 } from "@/lib/finance/secrets";
import { getServerSession, type NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";

const MAX_ATTEMPTS = 10; // per address, per 15 minutes

export const authOptions: NextAuthOptions = {
    // Mixing in the password hash signs out every device when the password changes.
    secret:
        process.env.NEXTAUTH_SECRET &&
        sha256(`${process.env.NEXTAUTH_SECRET}|${process.env.FINANCE_PASSWORD_HASH}`),
    providers: [
        CredentialsProvider({
            credentials: { email: {}, password: {} },
            async authorize(credentials, req) {
                // Vercel sets this header itself, so visitors can't fake it there.
                const forwarded = req.headers?.["x-forwarded-for"];
                const address = String(forwarded ?? "local").split(",")[0].trim();
                let attempts;
                try {
                    attempts = await countLoginAttempt(pool(), address);
                } catch {
                    // next-auth shows thrown messages to the visitor, so say little.
                    console.error("Login check failed: database unavailable");
                    throw new Error("unavailable");
                }
                if (attempts > MAX_ATTEMPTS) throw new Error("locked");
                // Always check the password, so timing doesn't reveal the email.
                const passwordOk = await passwordMatches(
                    credentials?.password,
                    process.env.FINANCE_PASSWORD_HASH,
                );
                if (!passwordOk || !isOwner(credentials?.email)) return null;
                await clearLoginAttempts(pool(), address);
                return { id: "owner", email: credentials!.email };
            },
        }),
    ],
    session: { strategy: "jwt", maxAge: 7 * 24 * 60 * 60 },
    pages: { signIn: "/finance", error: "/finance" },
};

/** Re-checked on every request, so changing the owner locks out old sessions. */
export async function signedInAsOwner(): Promise<boolean> {
    const session = await getServerSession(authOptions);
    return isOwner(session?.user?.email);
}

export async function requireOwner() {
    if (!(await signedInAsOwner())) throw new Error("Not signed in");
}
