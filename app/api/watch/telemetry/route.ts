import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

const telemetryFields = [
  "temperature_c", "humidity_percent", "pressure_hpa", "bpm", "spo2",
  "battery_percent", "wifi_rssi", "wifi_connected", "sensor_status",
  "firmware_version", "accel_x", "accel_y", "accel_z", "steps",
  "activity_state", "recorded_at"
] as const;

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

    const payload: Record<string, unknown> = {};
    for (const field of telemetryFields) {
      if (Object.prototype.hasOwnProperty.call(body, field)) payload[field] = body[field];
    }
    if (payload.sensor_status == null || typeof payload.sensor_status !== "object" || Array.isArray(payload.sensor_status)) {
      payload.sensor_status = {};
    }
    if (typeof payload.wifi_connected !== "boolean") payload.wifi_connected = false;

    const supabase = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { "x-device-id": deviceId, "x-device-token": token } }
    });

    // The existing database RPC verifies SHA-256(device token), enforces sensor
    // bounds, writes watch_telemetry + heart_readings, and updates last_seen_at.
    // The device token is never stored in plaintext or exposed to the browser.
    const { data, error } = await supabase.rpc("record_watch_telemetry", {
      p_device_id: deviceId,
      p_device_token: token,
      p_payload: payload
    });

    if (error) {
      const unauthorized = error.code === "28000" || /invalid.*credential|inactive watch/i.test(error.message);
      return NextResponse.json(
        { error: unauthorized ? "Device pairing is invalid or inactive." : "The watch payload was rejected. Check sensor values and pairing." },
        { status: unauthorized ? 401 : 400, headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    return NextResponse.json(data ?? { ok: true }, {
      status: 201,
      headers: { "Cache-Control": "no-store, max-age=0" }
    });
  } catch (error) {
    console.error("MindPulse telemetry route error:", error);
    return NextResponse.json({ error: "Could not process watch telemetry." }, { status: 400 });
  }
}
