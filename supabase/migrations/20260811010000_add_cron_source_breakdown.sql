-- Store structured per-source collection outcomes for unattended cron debugging.

alter table public.cron_runs
  add column if not exists source_breakdown jsonb not null default '{}'::jsonb;

alter table public.cron_runs
  drop constraint if exists cron_runs_status_check;

alter table public.cron_runs
  add constraint cron_runs_status_check
  check (status in ('running', 'completed', 'partial', 'failed'));

alter table public.cron_runs
  drop constraint if exists cron_runs_source_breakdown_is_object;

alter table public.cron_runs
  add constraint cron_runs_source_breakdown_is_object
  check (jsonb_typeof(source_breakdown) = 'object');

create index if not exists cron_runs_source_breakdown_idx
  on public.cron_runs using gin (source_breakdown);
