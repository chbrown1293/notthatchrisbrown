"use client";

import { Lock } from "lucide-react";
import { signIn } from "next-auth/react";
import { button, card } from "./ui";

export function SignIn({ failed }: { failed: boolean }) {
    return (
        <main className="flex min-h-screen items-center justify-center p-6">
            <div className={`${card} w-full max-w-sm text-center`}>
                <Lock className="mx-auto mb-4 text-lime-400" aria-hidden />
                <h1 className="mb-6 text-xl font-bold">Private</h1>
                {failed && (
                    <p role="alert" className="mb-4 text-sm text-orange-300">
                        That account can&apos;t sign in here.
                    </p>
                )}
                <button
                    className={`${button} w-full justify-center`}
                    onClick={() => signIn("google", { callbackUrl: "/finance" })}
                >
                    Sign in with Google
                </button>
            </div>
        </main>
    );
}
