import { isOwner } from "@/lib/finance/secrets";
import { getServerSession, type NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";

export const authOptions: NextAuthOptions = {
    providers: [
        GoogleProvider({
            clientId: process.env.GOOGLE_CLIENT_ID ?? "",
            clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
        }),
    ],
    session: { strategy: "jwt", maxAge: 7 * 24 * 60 * 60 },
    pages: { signIn: "/finance", error: "/finance" },
    callbacks: {
        signIn: ({ profile }) =>
            isOwner(
                profile?.email,
                (profile as { email_verified?: boolean })?.email_verified,
            ),
    },
};

/** Re-checked on every request, so changing the owner locks out old sessions. */
export async function signedInAsOwner(): Promise<boolean> {
    const session = await getServerSession(authOptions);
    return isOwner(session?.user?.email, true);
}

export async function requireOwner() {
    if (!(await signedInAsOwner())) throw new Error("Not signed in");
}
