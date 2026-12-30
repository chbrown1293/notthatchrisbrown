// Creates the finance tables. Run with: npm run finance:schema
import { readFileSync } from "node:fs";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query(
    readFileSync(new URL("../lib/finance/schema.sql", import.meta.url), "utf8"),
);
await client.end();
console.log("Finance tables are ready.");
