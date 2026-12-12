create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  name text not null,
  bio text not null default '',
  avatar text,
  email_verified_at timestamptz,
  created_at timestamptz not null default now()
);
create index users_name on users (lower(name));

create table sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create index sessions_user on sessions (user_id);

create table email_verifications (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  token text not null unique,
  url text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
