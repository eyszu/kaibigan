create table posts (
  seq bigint generated always as identity unique,   -- cursor for paging; always increasing
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references users(id) on delete cascade,
  body text not null default '',
  image text,
  visibility text not null default 'friends' check (visibility in ('public', 'friends')),
  created_at timestamptz not null default now()
);
create index posts_author on posts (author_id, seq desc);

create table post_likes (
  post_id uuid not null references posts(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
