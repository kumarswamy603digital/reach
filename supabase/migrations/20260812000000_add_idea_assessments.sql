-- Add the build and demand assessments shown in daily briefings.
-- Existing rows receive an explicit legacy value; all newly generated rows are
-- validated by the application before they are written.

alter table public.daily_ideas
  add column if not exists build_difficulty text not null default 'moderate',
  add column if not exists build_summary text not null
    default 'Build scope was not assessed for this archived idea.',
  add column if not exists market_demand text not null default 'emerging',
  add column if not exists market_demand_summary text not null
    default 'Demand was not assessed for this archived idea.';

alter table public.daily_ideas
  drop constraint if exists daily_ideas_build_difficulty_check,
  add constraint daily_ideas_build_difficulty_check
    check (build_difficulty in ('easy', 'moderate', 'advanced')),
  drop constraint if exists daily_ideas_market_demand_check,
  add constraint daily_ideas_market_demand_check
    check (market_demand in ('emerging', 'validated', 'strong'));

create index if not exists daily_ideas_date_difficulty_idx
  on public.daily_ideas (
    date desc,
    (case build_difficulty
      when 'easy' then 1
      when 'moderate' then 2
      when 'advanced' then 3
    end),
    rank
  );
