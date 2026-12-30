import {
    createCipheriv,
    createDecipheriv,
    createHash,
    randomBytes,
    scrypt,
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
export function isOwner(email: unknown): boolean {
    const owner = process.env.FINANCE_OWNER_EMAIL?.trim().toLowerCase();
    return (
        !!owner && typeof email === "string" && email.trim().toLowerCase() === owner
    );
}

const derive = (password: string, salt: Buffer) =>
    new Promise<Buffer>((resolve, reject) =>
        scrypt(
            password.normalize("NFKC"),
            salt,
            32,
            { N: 2 ** 16, r: 8, p: 1, maxmem: 2 ** 27 },
            (err, key) => (err ? reject(err) : resolve(key)),
        ),
    );

export const MIN_PASSWORD = 14;

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await derive(password, salt);
    return `${salt.toString("base64url")}.${key.toString("base64url")}`;
}

/** Fails closed when the stored hash is missing or malformed. */
export async function passwordMatches(password: unknown, stored: string | undefined) {
    const [salt, key] = (stored ?? "").trim().split(".");
    const expected = Buffer.from(key ?? "", "base64url");
    if (typeof password !== "string" || password.length > 1000) return false;
    if (!salt || expected.length !== 32) return false;
    return timingSafeEqual(
        await derive(password, Buffer.from(salt, "base64url")),
        expected,
    );
}
