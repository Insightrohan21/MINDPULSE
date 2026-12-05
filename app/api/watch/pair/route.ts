import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) {
      return NextResponse.json({ error: "Supabase is not configured." }, { status: 503 });
    }

    const supabase = createServerClient(url, key, {
      cookies: {
        getAll() { return cookieStore.getAll(); },
        setAll(values) {
          try {
            values.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {}
        }
      }
    });

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Sign in before pairing your watch." }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const deviceId = typeof body.device_id === "string" ? body.device_id.trim() : "MINDPULSE-ESP32-01";
    const deviceName = typeof body.device_name === "string" ? body.device_name.trim().slice(0, 80) : "MindPulse Watch";
    if (!/^[A-Za-z0-9_-]{3,80}$/.test(deviceId)) {
      return NextResponse.json({ error: "Invalid device ID." }, { status: 400 });
    }

    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
    const { data: existing, error: lookupError } = await supabase
      .from("watch_devices")
      .select("device_id")
      .eq("device_id", deviceId)
      .maybeSingle();

    if (lookupError) {
      return NextResponse.json({ error: "Could not check the device pairing record." }, { status: 500 });
    }

    const values = {
      user_id: user.id,
      device_id: deviceId,
      token_hash: tokenHash,
      device_name: deviceName,
      is_active: true,
      last_seen_at: null,
      firmware_version: null
    };

    const save = existing
      ? await supabase.from("watch_devices").update(values).eq("device_id", deviceId).eq("user_id", user.id)
      : await supabase.from("watch_devices").insert(values);

    if (save.error) {
      return NextResponse.json({
        error: "Could not pair this device. It may already belong to another account."
      }, { status: 409 });
    }

    return NextResponse.json({
      ok: true,
      device_id: deviceId,
      device_name: deviceName,
      token,
      endpoint: new URL("/api/watch/telemetry", request.url).toString(),
      message: "Copy this token into your ESP32 firmware now. It is shown only once."
    }, { status: 201, headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    console.error("MindPulse watch pairing error:", error);
    return NextResponse.json({ error: "Could not create a device pairing token." }, { status: 500 });
  }
}
