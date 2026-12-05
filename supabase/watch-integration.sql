-- MindPulse watch integration extension (existing watch tables are preserved)
alter table public.watch_devices
  add column if not exists firmware_version text;

alter table public.watch_telemetry
  add column if not exists pressure_hpa numeric(8,2),
  add column if not exists firmware_version text;

grant select, insert, update on public.watch_devices to authenticated;
grant select on public.watch_telemetry to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'watch_telemetry'
  ) then
    alter publication supabase_realtime add table public.watch_telemetry;
  end if;
end $$;
