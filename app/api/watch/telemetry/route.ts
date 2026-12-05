import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

function numberOrNull(value: unknown, min: number, max: number, integer = false): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) return null;
  if (integer && !Number.isInteger(value)) return null;
  return value;
}

export async function POST(request: NextRequest) {
  try {
    const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    const deviceId = (request.headers.get("x-device-id") ?? "").trim();
    if (token.length < 32 || !/^[A-Za-z0-9_-]{3,80}$/.test(deviceId)) {
      return NextResponse.json({ error: "Missing or invalid device credentials." }, { status: 401 });
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) {
      return NextResponse.json({ error: "Telemetry storage is not configured." }, { status: 503 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Send a valid JSON telemetry payload." }, { status: 400 });
    }

    const supabase = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { "x-device-id": deviceId, "x-device-token": token } }
    });

    // The database RLS policies hash the device token from these request headers.
    // No service-role key is used by this public device-ingest endpoint.
    const { data: device, error: deviceError } = await supabase
      .from("watch_devices")
      .select("device_id,user_id,is_active")
      .eq("device_id", deviceId)
      .maybeSingle();

    if (deviceError || !device || !device.is_active) {
      return NextResponse.json({ error: "Device pairing is invalid or inactive." }, { status: 401 });
    }

    const bpm = numberOrNull(body.bpm, 40, 200);
    const spo2 = numberOrNull(body.spo2, 0, 100);
    const temperature = numberOrNull(body.temperature_c, -40, 85);
    const humidity = numberOrNull(body.humidity_percent, 0, 100);
    const pressure = numberOrNull(body.pressure_hpa, 300, 1200);
    const battery = numberOrNull(body.battery_percent, 0, 100, true);
    const wifiRssi = numberOrNull(body.wifi_rssi, -120, 0, true);
    const accelX = numberOrNull(body.accel_x, -100, 100);
    const accelY = numberOrNull(body.accel_y, -100, 100);
    const accelZ = numberOrNull(body.accel_z, -100, 100);
    const steps = numberOrNull(body.steps, 0, 200000, true);

    const rawStatus = body.sensor_status && typeof body.sensor_status === "object" && !Array.isArray(body.sensor_status)
      ? body.sensor_status as Record<string, unknown>
      : {};
    const sensorStatus = {
      max30102: rawStatus.max30102 === true,
      bmp280: rawStatus.bmp280 === true,
      bma400: rawStatus.bma400 === true
    };
    const firmwareVersion = typeof body.firmware_version === "string"
      ? body.firmware_version.trim().slice(0, 40)
      : null;
    const activityState = typeof body.activity_state === "string"
      ? body.activity_state.trim().slice(0, 60)
      : null;
    const wifiConnected = body.wifi_connected !== false;
    const now = new Date().toISOString();

    const { data: saved, error: saveError } = await supabase
      .from("watch_telemetry")
      .insert({
        user_id: device.user_id,
        device_id: deviceId,
        temperature_c: temperature,
        humidity_percent: humidity,
        bpm,
        spo2,
        battery_percent: battery,
        wifi_rssi: wifiRssi,
        wifi_connected: wifiConnected,
        sensor_status: sensorStatus,
        pressure_hpa: pressure,
        firmware_version: firmwareVersion,
        accel_x: accelX,
        accel_y: accelY,
        accel_z: accelZ,
        steps,
        activity_state: activityState,
        recorded_at: now,
        received_at: now
      })
      .select("id,recorded_at,received_at")
      .single();

    if (saveError || !saved) {
      console.error("MindPulse telemetry insert failed:", saveError?.message);
      return NextResponse.json({ error: "Could not save watch telemetry." }, { status: 500 });
    }

    let heartReadingSaved = false;
    if (bpm !== null) {
      const { error: heartError } = await supabase.from("heart_readings").insert({
        user_id: device.user_id,
        bpm: Math.round(bpm),
        spo2,
        source: "watch",
        recorded_at: now
      });
      heartReadingSaved = !heartError;
      if (heartError) console.error("MindPulse heart reading insert failed:", heartError.message);
    }

    await supabase.from("watch_devices")
      .update({ last_seen_at: now, firmware_version: firmwareVersion })
      .eq("device_id", deviceId);

    return NextResponse.json({
      ok: true,
      device_id: deviceId,
      telemetry_id: saved.id,
      received_at: saved.received_at,
      heart_reading_saved: heartReadingSaved
    }, { status: 201, headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    console.error("MindPulse telemetry route error:", error);
    return NextResponse.json({ error: "Could not process watch telemetry." }, { status: 400 });
  }
}
