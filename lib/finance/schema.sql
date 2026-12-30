-- Safe to re-run. Apply with: npm run finance:schema
create table if not exists accounts (
    id text primary key,
    name text not null,
    institution text not null default '',
    kind text not null check (kind in ('bank', 'credit')),
    currency text not null,
    balance_cents bigint,
    balance_date date,
    source text not null check (source in ('simplefin', 'csv')),
    hidden boolean not null default false,
    csv_mapping jsonb,
    created_at date not null default current_date
);

create table if not exists transactions (
    id bigint generated always as identity primary key,
    account_id text not null references accounts (id) on delete cascade,
    external_id text not null,
    source text not null check (source in ('simplefin', 'csv')),
    date date not null,
    amount_cents bigint not null,
    description text not null,
    category text not null,
    category_locked boolean not null default false,
    unique (account_id, external_id)
);

create index if not exists transactions_date on transactions (date);

create table if not exists category_rules (
    pattern text primary key,
    category text not null
);

create table if not exists settings (
    key text primary key,
    value text not null,
    updated_at timestamptz not null default now()
);

create table if not exists chats (
    id uuid primary key,
    title text not null,
    -- json, not jsonb: it keeps key order, so an asset can be compared with a saved dashboard
    messages json not null,
    assets json not null default '[]',
    updated_at timestamptz not null default now()
);
