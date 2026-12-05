import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const deviceToken = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    const deviceId = request.headers.get("x-device-id")?.trim() ?? "";
    if (!deviceToken || deviceToken.length < 32 || !deviceId || deviceId.length > 64) {
      return NextResponse.json({ error: "Missing or invalid watch credentials." }, { status: 401 });
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !publishableKey) {
      return NextResponse.json({ error: "MindPulse backend is not configured." }, { status: 503 });
    }

    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Telemetry payload must be a JSON object." }, { status: 400 });
    }

    // The database RPC validates the device token hash, validates readings,
    // writes telemetry, and updates the device's last-seen timestamp atomically.
    const supabase = createClient(url, publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const { data, error } = await supabase.rpc("record_watch_telemetry", {
      p_device_id: deviceId,
      p_device_token: deviceToken,
      p_payload: body
    });

    if (error) {
      const unauthorized = error.code === "28000" || /invalid.*credentials/i.test(error.message);
      console.error("MindPulse watch RPC error:", error.code, error.message);
      return NextResponse.json(
        { error: unauthorized ? "Invalid or inactive watch credentials." : "Could not save watch telemetry." },
        { status: unauthorized ? 401 : 400 }
      );
    }

    return NextResponse.json(data ?? { ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("MindPulse telemetry route error:", error);
    return NextResponse.json({ error: "Invalid telemetry request." }, { status: 400 });
  }
}
