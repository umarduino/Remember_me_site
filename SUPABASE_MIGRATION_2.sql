-- Add preference columns to user_profiles
alter table user_profiles add column if not exists word_count_goal int default 0;
alter table user_profiles add column if not exists theme text default 'vanilla';
alter table user_profiles add column if not exists dark_mode boolean default false;
alter table user_profiles add column if not exists display_name_pref text;

-- Collections table
create table if not exists collections (
  id          uuid primary key default uuid_generate_v4(),
  user_id     uuid references auth.users(id) on delete cascade not null,
  name        text not null,
  emoji       text not null default '📓',
  color       text default '#8AB49A',
  created_at  timestamptz default now() not null
);

alter table collections enable row level security;

create policy "Users see own collections"
  on collections for all
  using (auth.uid() = user_id);

create index if not exists idx_collections_user_id on collections(user_id);
