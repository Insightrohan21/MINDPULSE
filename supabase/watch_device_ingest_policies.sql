-- MindPulse watch ingestion: token-scoped anon access through RLS.
-- This is additive; existing user-facing tables and policies are retained.
drop policy if exists "Device token can read its own device" on public.watch_devices;
create policy "Device token can read its own device"
on public.watch_devices for select to anon
using (
  is_active
  and device_id = coalesce(current_setting('request.headers', true)::jsonb ->> 'x-device-id', '')
  and token_hash = encode(extensions.digest(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-device-token', ''), 'sha256'), 'hex')
);

drop policy if exists "Device token can update its own device" on public.watch_devices;
create policy "Device token can update its own device"
on public.watch_devices for update to anon
using (
  is_active
  and device_id = coalesce(current_setting('request.headers', true)::jsonb ->> 'x-device-id', '')
  and token_hash = encode(extensions.digest(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-device-token', ''), 'sha256'), 'hex')
)
with check (
  is_active
  and device_id = coalesce(current_setting('request.headers', true)::jsonb ->> 'x-device-id', '')
  and token_hash = encode(extensions.digest(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-device-token', ''), 'sha256'), 'hex')
);

drop policy if exists "Device token can insert its own telemetry" on public.watch_telemetry;
create policy "Device token can insert its own telemetry"
on public.watch_telemetry for insert to anon
with check (
  exists (
    select 1 from public.watch_devices d
    where d.device_id = watch_telemetry.device_id
      and d.user_id = watch_telemetry.user_id
      and d.is_active
  )
);

drop policy if exists "Device token can insert its own heart readings" on public.heart_readings;
create policy "Device token can insert its own heart readings"
on public.heart_readings for insert to anon
with check (
  exists (
    select 1 from public.watch_devices d
    where d.device_id = coalesce(current_setting('request.headers', true)::jsonb ->> 'x-device-id', '')
      and d.user_id = heart_readings.user_id
      and d.is_active
  )
);
