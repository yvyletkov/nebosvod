-- Выполните этот скрипт один раз в Supabase Dashboard → SQL Editor

create table if not exists public.skies (
  id text primary key,
  name text not null,
  school_year text not null,
  archived_years jsonb not null default '[]'::jsonb,
  created bigint not null,
  pass_hash text,
  star_of_week jsonb
);

create table if not exists public.stars (
  id text primary key,
  sky_id text not null references public.skies(id) on delete cascade,
  name text not null,
  template text not null default 'classic5',
  school_year text not null,
  archived boolean not null default false,
  created bigint not null,
  updated bigint not null,
  answers jsonb not null default '{}'::jsonb,
  trail jsonb not null default '[]'::jsonb,
  ocr_meta jsonb,
  front_cutout_path text,
  front_original_path text,
  back_original_path text
);

create index if not exists idx_stars_sky_id on public.stars(sky_id);

-- Закрываем прямой доступ anon/authenticated через PostgREST (сервер ходит через service_role)
alter table public.skies enable row level security;
alter table public.stars enable row level security;

-- Права для service_role (если в проекте ограничены права по умолчанию)
grant usage on schema public to service_role;
grant all on table public.skies, public.stars to service_role;

-- Приватный бакет для оригинальных фотографий и вырезанных звёзд
insert into storage.buckets (id, name, public)
values ('nebosvod', 'nebosvod', false)
on conflict (id) do nothing;
