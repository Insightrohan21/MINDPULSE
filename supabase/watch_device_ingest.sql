-- MindPulse ESP32 telemetry ingestion.
-- Device tokens are supplied only in request headers and compared as SHA-256 hashes.
-- The RPC runs as invoker; RLS constrains the device row and all inserted readings.
drop policy if exists "Device token can read its own device" on public.watch_devices;
create policy "Device token can read its own device"
on public.watch_devices for select to anon
using (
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

create or replace function public.record_watch_telemetry(
  p_device_id text,
  p_device_token text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_device public.watch_devices%rowtype;
  v_temperature numeric;
  v_humidity numeric;
  v_pressure numeric;
  v_bpm integer;
  v_spo2 numeric;
  v_battery integer;
  v_rssi integer;
  v_accel_x numeric;
  v_accel_y numeric;
  v_accel_z numeric;
  v_steps integer;
  v_activity_state text;
  v_firmware text;
  v_recorded_at timestamptz;
  v_id bigint;
  v_received_at timestamptz;
begin
  if p_device_id is null or p_device_token is null or length(p_device_token) < 32 then
    raise exception 'Invalid device credentials' using errcode = '28000';
  end if;

  select * into v_device
  from public.watch_devices
  where device_id = p_device_id
    and token_hash = encode(extensions.digest(p_device_token, 'sha256'), 'hex')
    and is_active = true;

  if not found then
    raise exception 'Invalid or inactive watch credentials' using errcode = '28000';
  end if;

  v_temperature := nullif(p_payload->>'temperature_c', '')::numeric;
  v_humidity := nullif(p_payload->>'humidity_percent', '')::numeric;
  v_pressure := nullif(p_payload->>'pressure_hpa', '')::numeric;
  v_bpm := nullif(p_payload->>'bpm', '')::integer;
  v_spo2 := nullif(p_payload->>'spo2', '')::numeric;
  v_battery := nullif(p_payload->>'battery_percent', '')::integer;
  v_rssi := nullif(p_payload->>'wifi_rssi', '')::integer;
  v_accel_x := nullif(p_payload->>'accel_x', '')::numeric;
  v_accel_y := nullif(p_payload->>'accel_y', '')::numeric;
  v_accel_z := nullif(p_payload->>'accel_z', '')::numeric;
  v_steps := nullif(p_payload->>'steps', '')::integer;
  v_activity_state := left(nullif(p_payload->>'activity_state', ''), 40);
  v_firmware := left(nullif(p_payload->>'firmware_version', ''), 40);
  v_recorded_at := coalesce(nullif(p_payload->>'recorded_at', '')::timestamptz, now());

  if v_temperature is not null and (v_temperature < -40 or v_temperature > 125) then raise exception 'Invalid temperature'; end if;
  if v_humidity is not null and (v_humidity < 0 or v_humidity > 100) then raise exception 'Invalid humidity'; end if;
  if v_pressure is not null and (v_pressure < 300 or v_pressure > 1200) then raise exception 'Invalid pressure'; end if;
  if v_bpm is not null and (v_bpm < 25 or v_bpm > 240) then raise exception 'Invalid BPM'; end if;
  if v_spo2 is not null and (v_spo2 < 0 or v_spo2 > 100) then raise exception 'Invalid SpO2'; end if;
  if v_battery is not null and (v_battery < 0 or v_battery > 100) then raise exception 'Invalid battery'; end if;
  if v_rssi is not null and (v_rssi < -127 or v_rssi > 0) then raise exception 'Invalid Wi-Fi RSSI'; end if;
  if v_accel_x is not null and (v_accel_x < -16 or v_accel_x > 16) then raise exception 'Invalid X acceleration'; end if;
  if v_accel_y is not null and (v_accel_y < -16 or v_accel_y > 16) then raise exception 'Invalid Y acceleration'; end if;
  if v_accel_z is not null and (v_accel_z < -16 or v_accel_z > 16) then raise exception 'Invalid Z acceleration'; end if;
  if v_steps is not null and v_steps < 0 then raise exception 'Invalid steps'; end if;
  if v_temperature is null and v_humidity is null and v_pressure is null and v_bpm is null and v_spo2 is null and v_battery is null and v_rssi is null and v_accel_x is null and v_accel_y is null and v_accel_z is null and v_steps is null and v_activity_state is null then
    raise exception 'No sensor readings supplied';
  end if;
  if abs(extract(epoch from (now() - v_recorded_at))) > 86400 then
    raise exception 'Reading timestamp must be within 24 hours';
  end if;

  insert into public.watch_telemetry (
    user_id, device_id, temperature_c, humidity_percent, pressure_hpa,
    bpm, spo2, battery_percent, wifi_rssi, wifi_connected,
    sensor_status, firmware_version, accel_x, accel_y, accel_z, steps,
    activity_state, recorded_at
  ) values (
    v_device.user_id, v_device.device_id, v_temperature, v_humidity, v_pressure,
    v_bpm, v_spo2, v_battery, v_rssi,
    coalesce((p_payload->>'wifi_connected')::boolean, false),
    case when jsonb_typeof(p_payload->'sensor_status') = 'object' then p_payload->'sensor_status' else '{}'::jsonb end,
    v_firmware, v_accel_x, v_accel_y, v_accel_z, v_steps, v_activity_state, v_recorded_at
  ) returning id, received_at into v_id, v_received_at;

  if v_bpm is not null then
    insert into public.heart_readings(user_id, bpm, spo2, source, recorded_at)
    values (v_device.user_id, v_bpm, v_spo2, 'watch', v_recorded_at);
  end if;

  return jsonb_build_object('ok', true, 'id', v_id, 'received_at', v_received_at);
end;
$function$;

revoke execute on function public.record_watch_telemetry(text,text,jsonb) from public, authenticated;
grant execute on function public.record_watch_telemetry(text,text,jsonb) to anon;
