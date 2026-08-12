-- Daily startup-idea-generation pipeline
-- The composite unique constraint on raw_posts(source, external_id) is the
-- authoritative deduplication boundary for concurrent ingestion workers.

create extension if not exists pgcrypto;

create table public.raw_posts (
  id uuid primary key default gen_random_uuid(),
  source text not null
    check (source in ('reddit', 'hn', 'github', 'producthunt', 'stackoverflow')),
  external_id text not null,
  title text not null,
  body text not null,
  url text not null,
  score integer not null default 0,
  subreddit_or_repo text,
  created_at timestamptz not null,
  fetched_at timestamptz not null default now(),

  constraint raw_posts_source_external_id_key unique (source, external_id)
);

create table public.pain_points (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.raw_posts(id) on delete cascade,
  pain_point_text text not null,
  signal_score integer not null,
  model_used text not null,
  created_at timestamptz not null default now()
);

create table public.daily_ideas (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  idea_text text not null,
  pain_point_summary text not null,
  target_user text not null,
  sources_used jsonb not null default '[]'::jsonb,
  rank integer not null check (rank between 1 and 5),
  sent_at timestamptz,

  -- Five ideas are stored per day, so the daily rank—not the date alone—is
  -- unique. This prevents duplicate rank slots while preserving all 5 ideas.
  constraint daily_ideas_date_rank_key unique (date, rank),
  constraint daily_ideas_sources_used_is_array
    check (jsonb_typeof(sources_used) = 'array')
);

create table public.cron_runs (
  id uuid primary key default gen_random_uuid(),
  run_date date not null,
  status text not null
    check (status in ('running', 'completed', 'failed')),
  error_message text,
  started_at timestamptz not null default now(),
  completed_at timestamptz,

  constraint cron_runs_completion_order
    check (completed_at is null or completed_at >= started_at)
);

-- raw_posts_source_external_id_key already creates the optimal B-tree index for
-- SELECT/UPSERT dedupe checks using both source and external_id.
create index raw_posts_source_fetched_at_idx
  on public.raw_posts (source, fetched_at desc);

create index raw_posts_created_at_idx
  on public.raw_posts (created_at desc);

create index pain_points_post_id_idx
  on public.pain_points (post_id);

create index pain_points_signal_score_idx
  on public.pain_points (signal_score desc, created_at desc);

create index daily_ideas_date_idx
  on public.daily_ideas (date desc);

create index daily_ideas_sources_used_idx
  on public.daily_ideas using gin (sources_used);

create index daily_ideas_unsent_idx
  on public.daily_ideas (date desc, rank)
  where sent_at is null;

create index cron_runs_run_date_idx
  on public.cron_runs (run_date desc, started_at desc);

create index cron_runs_failed_idx
  on public.cron_runs (run_date desc, started_at desc)
  where status = 'failed';

-- RLS is deny-by-default. No anon or authenticated policies are created.
alter table public.raw_posts enable row level security;
alter table public.pain_points enable row level security;
alter table public.daily_ideas enable row level security;
alter table public.cron_runs enable row level security;

create policy "Service role has full access to raw posts"
  on public.raw_posts
  for all
  to service_role
  using (true)
  with check (true);

create policy "Service role has full access to pain points"
  on public.pain_points
  for all
  to service_role
  using (true)
  with check (true);

create policy "Service role has full access to daily ideas"
  on public.daily_ideas
  for all
  to service_role
  using (true)
  with check (true);

create policy "Service role has full access to cron runs"
  on public.cron_runs
  for all
  to service_role
  using (true)
  with check (true);

-- Explicit grants make the intended access model clear. The service_role also
-- has BYPASSRLS in Supabase, while client-facing roles receive no privileges.
revoke all on table public.raw_posts from public, anon, authenticated;
revoke all on table public.pain_points from public, anon, authenticated;
revoke all on table public.daily_ideas from public, anon, authenticated;
revoke all on table public.cron_runs from public, anon, authenticated;

grant all on table public.raw_posts to service_role;
grant all on table public.pain_points to service_role;
grant all on table public.daily_ideas to service_role;
grant all on table public.cron_runs to service_role;
