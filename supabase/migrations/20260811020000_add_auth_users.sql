-- Public profile extension for Supabase Auth users and email subscriptions.

create table public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  subscribed boolean not null default false,
  email_frequency text not null default 'daily'
    check (email_frequency in ('daily')),
  created_at timestamptz not null default now()
);

create index users_active_subscriptions_idx
  on public.users (email_frequency, created_at)
  where subscribed = true;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is null then
    return new;
  end if;

  insert into public.users (id, email, subscribed)
  values (
    new.id,
    new.email,
    new.email_confirmed_at is not null
  )
  on conflict (id) do update
    set email = excluded.email;

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

alter table public.users enable row level security;

create policy "Service role has full access to users"
  on public.users
  for all
  to service_role
  using (true)
  with check (true);

create policy "Users can read their own profile"
  on public.users
  for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "Users can update their own subscription"
  on public.users
  for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

revoke all on table public.users from public, anon, authenticated;
grant select on table public.users to authenticated;
grant update (subscribed, email_frequency) on table public.users to authenticated;
grant all on table public.users to service_role;
