import {
    createCipheriv,
    createDecipheriv,
    createHash,
    randomBytes,
    timingSafeEqual,
} from "node:crypto";

function key() {
    const k = Buffer.from(process.env.FINANCE_ENCRYPTION_KEY ?? "", "base64");
    if (k.length !== 32)
        throw new Error("FINANCE_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
    return k;
}

export function encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key(), iv);
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function decrypt(sealed: string): string {
    const b = Buffer.from(sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12), {
        authTagLength: 16,
    });
    decipher.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([
        decipher.update(b.subarray(28)),
        decipher.final(),
    ]).toString("utf8");
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Fails closed: a missing or empty expected secret never matches. */
export function secretMatches(given: string | null, expected: string | undefined) {
    if (!given || !expected) return false;
    return timingSafeEqual(
        Buffer.from(sha256(given)),
        Buffer.from(sha256(expected)),
    );
}

/** The only check that decides who can see the finances. Fails closed. */
export function isOwner(email: unknown, verified: unknown): boolean {
    const owner = process.env.FINANCE_OWNER_EMAIL?.trim().toLowerCase();
    return (
        !!owner &&
        verified === true &&
        typeof email === "string" &&
        email.trim().toLowerCase() === owner
    );
}
