// Turns a password into a hash for FINANCE_PASSWORD_HASH. Run with: npm run finance:password
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { hashPassword, MIN_PASSWORD } from "../lib/finance/secrets.ts";

const hidden = new Writable({ write: (_chunk, _enc, done) => done() });
const rl = createInterface({ input: process.stdin, output: hidden, terminal: true });
const lines = rl[Symbol.asyncIterator]();
const ask = async (question: string) => {
    process.stdout.write(question);
    const { value } = await lines.next();
    process.stdout.write("\n");
    return String(value ?? "");
};

const password = await ask(`Password (${MIN_PASSWORD}+ characters, not shown): `);
const again = await ask("Same again: ");
rl.close();
if (password.length < MIN_PASSWORD) {
    console.error(`Use at least ${MIN_PASSWORD} characters.`);
    process.exit(1);
}
if (password !== again) {
    console.error("Those didn't match.");
    process.exit(1);
}
console.log(`\nFINANCE_PASSWORD_HASH=${await hashPassword(password)}`);
