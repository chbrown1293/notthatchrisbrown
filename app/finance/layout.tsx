import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Finance",
    description: null,
    robots: { index: false, follow: false },
};

export default function FinanceLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    return (
        <div className="min-h-screen bg-[#0d140d] text-slate-200 [color-scheme:dark]">
            {children}
        </div>
    );
}
