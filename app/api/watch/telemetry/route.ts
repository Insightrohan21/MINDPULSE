import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";

export const runtime = "nodejs";

function validNumber(value: unknown, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export async function POST(request: NextRequest) {
  try {
    const bearer = request.headers.get("authorization") ?? "";
    const token = bearer.startsWith("Bearer ") ? bearer.slice(7).trim() : "";
    const deviceId = request.headers.get("x-device-id")?.trim() ?? "";
    if (!token || !deviceId || deviceId.length > 64) {
      return NextResponse.json({ error: "Missing device credentials." }, { status: 401 });
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) {
      return NextResponse.json({ error: "Watch ingestion is not configured on the server." }, { status: 503 });
    }

    const supabase = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const { data: device, error: deviceError } = await supabase
      .from("watch_devices")
      .select("device_id,user_id")
      .eq("device_id", deviceId)
      .eq("token_hash", tokenHash)
      .maybeSingle();

    if (deviceError || !device) {
      return NextResponse.json({ error: "Invalid watch credentials." }, { status: 401 });
    }

    const body = await request.json();
    const bpm = body.bpm == null ? null : body.bpm;
    const spo2 = body.spo2 == null ? null : body.spo2;
    const temperature = body.temperature_c == null ? null : body.temperature_c;
    const pressure = body.pressure_hpa == null ? null : body.pressure_hpa;
    const humidity = body.humidity_percent == null ? null : body.humidity_percent;
    const wifiConnected = typeof body.wifi_connected === "boolean" ? body.wifi_connected : true;
    const battery = body.battery_percent == null ? null : body.battery_percent;
    const wifi = body.wifi_rssi == null ? null : body.wifi_rssi;

    if (bpm !== null && (!Number.isInteger(bpm) || !validNumber(bpm, 25, 240))) {
      return NextResponse.json({ error: "Invalid BPM value." }, { status: 400 });
    }
    if (spo2 !== null && !validNumber(spo2, 0, 100)) {
      return NextResponse.json({ error: "Invalid SpO2 value." }, { status: 400 });
    }
    if (temperature !== null && !validNumber(temperature, -40, 125)) {
      return NextResponse.json({ error: "Invalid temperature value." }, { status: 400 });
    }
    if (pressure !== null && !validNumber(pressure, 300, 1200)) {
      return NextResponse.json({ error: "Invalid pressure value." }, { status: 400 });
    }
    if (battery !== null && (!Number.isInteger(battery) || !validNumber(battery, 0, 100))) {
      return NextResponse.json({ error: "Invalid battery value." }, { status: 400 });
    }
    if (wifi !== null && (!Number.isInteger(wifi) || !validNumber(wifi, -127, 0))) {
      return NextResponse.json({ error: "Invalid Wi-Fi signal value." }, { status: 400 });
    }

    if (humidity !== null && !validNumber(humidity, 0, 100)) {
      return NextResponse.json({ error: "Invalid humidity value." }, { status: 400 });
    }
    const sensorStatus = body.sensor_status && typeof body.sensor_status === "object" && !Array.isArray(body.sensor_status)
      ? body.sensor_status : {};
    const firmwareVersion = typeof body.firmware_version === "string" ? body.firmware_version.slice(0, 40) : null;
    const telemetryRow = {
      device_id: device.device_id,
      user_id: device.user_id,
      bpm,
      spo2,
      temperature_c: temperature,
      humidity_percent: humidity,
      pressure_hpa: pressure,
      battery_percent: battery,
      wifi_rssi: wifi,
      wifi_connected: wifiConnected,
      firmware_version: firmwareVersion,
      sensor_status: sensorStatus
    };

    const { error: insertError } = await supabase.from("watch_telemetry").insert(telemetryRow);
    if (insertError) {
      console.error("MindPulse telemetry insert error:", insertError.message);
      return NextResponse.json({ error: "Could not save watch telemetry." }, { status: 500 });
    }

    if (bpm !== null) {
      const { error } = await supabase.from("heart_readings").insert({
        user_id: device.user_id, bpm, spo2, source: "watch"
      });
      if (error) {
        console.error("MindPulse heart reading insert error:", error.message);
        return NextResponse.json({ error: "Telemetry saved, but heart reading could not be saved." }, { status: 500 });
      }
    }

    const { error: updateError } = await supabase.from("watch_devices").update({
      last_seen_at: new Date().toISOString(),
      is_active: true,
      firmware_version: firmwareVersion
    }).eq("device_id", device.device_id);
    if (updateError) {
      console.error("MindPulse watch status update error:", updateError.message);
      return NextResponse.json({ error: "Telemetry saved, but device status could not be updated." }, { status: 500 });
    }

    return NextResponse.json({ ok: true, device_id: device.device_id });
  } catch (error) {
    console.error("MindPulse telemetry route error:", error);
    return NextResponse.json({ error: "Invalid telemetry request." }, { status: 400 });
  }
}
