This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Private finance dashboard (`/finance`)

Only the email and password you configure can open it. Bank data comes from [SimpleFIN](https://beta-bridge.simplefin.org) or CSV files.

1. Copy `.env.example` to `.env.local`. Run `npm run finance:password` to create the password hash, and fill in the rest.
2. Create the tables: `npm run finance:schema`
3. Add the same variables to Vercel (Production only). Set `NEXTAUTH_URL` to the live site address.
4. Deploy, open `/finance`, and paste a SimpleFIN setup token under Settings. It then syncs daily.

Keep a copy of `FINANCE_ENCRYPTION_KEY`, and use the same one locally and on Vercel. If it is lost, connect SimpleFIN again with a new token. Changing the password signs out every device.

### Investments

Read-only, through [SnapTrade Personal](https://dashboard.snaptrade.com) (free). Nothing it returns is stored.

1. Turn on two-factor authentication in SnapTrade, and connect your brokerage as **read-only**.
2. Create a Personal API key, and set `SNAPTRADE_CLIENT_ID` and `SNAPTRADE_CONSUMER_KEY` in `.env.local` and on Vercel (Production only). Never prefix them with `NEXT_PUBLIC_`.
3. For the "Value over time" chart, turn on the balance history add-on (free, beta).

Only `lib/finance/snaptrade.ts` uses the SDK, and it exposes eight read calls. A test fails if that changes. If the key may have leaked, replace it in SnapTrade.

| Problem | Try |
|---|---|
| "SnapTrade refused access" | Check both variables, then restart or redeploy |
| "Disconnected" or old figures | Reconnect the brokerage in SnapTrade |
| No live price for the typed-in holding | Check the ticker (Toronto ends in `.TO`), or type a price |

Past prices for the typed-in holding come from Yahoo Finance (free, unofficial). Only the ticker is sent; if it stops working, that holding drops out of "Value over time" and the page says so.

### AI chat

`AI_PROVIDER` picks who answers; `AI_MODEL` optionally picks the model. Redeploy after changing them on Vercel.

| `AI_PROVIDER` | Needs | Cost |
|---|---|---|
| `claude` | `ANTHROPIC_API_KEY` | Billed per use by Anthropic |
| `openai` | `OPENAI_API_KEY` | Billed per use by OpenAI |
| `ollama` | [Ollama](https://ollama.com) and `ollama pull qwen3:8b` | Free; only on your own computer |

Tests: `npm test`
