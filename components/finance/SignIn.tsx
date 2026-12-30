"use client";

import { Lock } from "lucide-react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { button, card, field } from "./ui";

const ERRORS: Record<string, string> = {
    locked: "Too many tries. Wait 15 minutes and try again.",
    unavailable: "Can't reach the database right now. Try again shortly.",
};

export function SignIn() {
    const router = useRouter();
    const [error, setError] = useState("");
    const [busy, start] = useTransition();
    return (
        <main className="flex min-h-screen items-center justify-center p-6">
            <form
                className={`${card} w-full max-w-sm space-y-4`}
                onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    start(async () => {
                        setError("");
                        const r = await signIn("credentials", {
                            email: data.get("email"),
                            password: data.get("password"),
                            redirect: false,
                        }).catch(() => undefined);
                        if (r?.ok) router.refresh();
                        else
                            setError(
                                ERRORS[r?.error ?? ""] ?? "Wrong email or password.",
                            );
                    });
                }}
            >
                <Lock className="mx-auto text-lime-400" aria-hidden />
                <h1 className="text-center text-xl font-bold">Private</h1>
                {error && (
                    <p role="alert" className="text-center text-sm text-orange-300">
                        {error}
                    </p>
                )}
                <label className="block text-sm">
                    Email
                    <input
                        name="email"
                        type="email"
                        required
                        autoComplete="username"
                        className={`${field} mt-1 w-full`}
                    />
                </label>
                <label className="block text-sm">
                    Password
                    <input
                        name="password"
                        type="password"
                        required
                        autoComplete="current-password"
                        className={`${field} mt-1 w-full`}
                    />
                </label>
                <button className={`${button} w-full justify-center`} disabled={busy}>
                    {busy ? "Signing in…" : "Sign in"}
                </button>
            </form>
        </main>
    );
}
