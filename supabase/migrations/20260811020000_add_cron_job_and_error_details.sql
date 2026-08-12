-- Track which pipeline stage produced each cron run and persist structured
-- error details so health checks, the dashboard, and alerts can diagnose
-- failures without guessing from the free-text error_message column.

alter table public.cron_runs
  add column if not exists job_name text not null default 'unknown';

alter table public.cron_runs
  add column if not exists error_details jsonb default null;

create index if not exists cron_runs_job_name_idx
  on public.cron_runs (job_name, run_date desc, started_at desc);

create index if not exists cron_runs_recent_status_idx
  on public.cron_runs (job_name, started_at desc)
  where status in ('completed', 'partial', 'failed');

comment on column public.cron_runs.job_name is
  'Pipeline stage that produced this run: collect, process, send, or dashboard.';
comment on column public.cron_runs.error_details is
  'Structured error payload (name, message, stack) for debugging failures.';
