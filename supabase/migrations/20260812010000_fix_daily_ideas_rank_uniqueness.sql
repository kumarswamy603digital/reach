-- A daily briefing contains five ranked ideas. Older project schemas used a
-- date-only unique constraint, which incorrectly allowed only one idea per day.

begin;

alter table public.daily_ideas
  drop constraint if exists daily_ideas_date_key;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.daily_ideas'::regclass
      and conname = 'daily_ideas_date_rank_key'
  ) then
    alter table public.daily_ideas
      add constraint daily_ideas_date_rank_key unique (date, rank);
  end if;
end
$$;

commit;
