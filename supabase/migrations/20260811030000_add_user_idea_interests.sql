-- Interest is user-specific, so the boolean belongs on the join table rather
-- than daily_ideas, where it would become a global value shared by all users.

create table public.user_idea_interest (
  user_id uuid not null references public.users(id) on delete cascade,
  idea_id uuid not null references public.daily_ideas(id) on delete cascade,
  interested boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, idea_id)
);

create index user_idea_interest_idea_id_idx
  on public.user_idea_interest (idea_id)
  where interested = true;

alter table public.user_idea_interest enable row level security;

create policy "Authenticated users can read daily ideas"
  on public.daily_ideas
  for select
  to authenticated
  using (true);

create policy "Users can read their own idea interests"
  on public.user_idea_interest
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can insert their own idea interests"
  on public.user_idea_interest
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own idea interests"
  on public.user_idea_interest
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own idea interests"
  on public.user_idea_interest
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Service role has full access to idea interests"
  on public.user_idea_interest
  for all
  to service_role
  using (true)
  with check (true);

revoke all on table public.user_idea_interest from public, anon, authenticated;
grant select on table public.daily_ideas to authenticated;
grant select, insert, update, delete
  on table public.user_idea_interest to authenticated;
grant all on table public.user_idea_interest to service_role;
