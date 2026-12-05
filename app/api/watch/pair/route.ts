import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { createHash, randomBytes } from "node:crypto";

export const runtime = "nodejs";

export async function POST(_request: NextRequest) {
  try {
    const cookieStore = await cookies();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) {
      return NextResponse.json({ error: "MindPulse backend is not configured." }, { status: 503 });
    }

    const supabase = createServerClient(url, key, {
      cookies: {
        getAll() { return cookieStore.getAll(); },
        setAll(values) {
          try { values.forEach(({ name, value, options }) => cookieStore.set(name, value, options)); } catch {}
        }
      }
    });

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Sign in before pairing your MindPulse watch." }, { status: 401 });
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const { data: existing, error: lookupError } = await supabase
      .from("watch_devices")
      .select("device_id")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupError) {
      return NextResponse.json({ error: "Watch pairing storage is not ready. Apply the watch integration SQL first." }, { status: 503 });
    }

    let deviceId = existing?.device_id as string | undefined;
    if (deviceId) {
      const { error } = await supabase.from("watch_devices")
        .update({ token_hash: tokenHash, last_seen_at: null, is_active: true })
        .eq("device_id", deviceId)
        .eq("user_id", user.id);
      if (error) return NextResponse.json({ error: "Could not refresh the watch pairing." }, { status: 500 });
    } else {
      deviceId = "MP-S3-" + randomBytes(4).toString("hex").toUpperCase();
      const { error } = await supabase.from("watch_devices").insert({
        device_id: deviceId, user_id: user.id, token_hash: tokenHash, device_name: "MindPulse ESP32-S3", is_active: true
      });
      if (error) return NextResponse.json({ error: "Could not create watch pairing." }, { status: 500 });
    }

    return NextResponse.json({
      device_id: deviceId,
      device_token: token,
      message: "Copy this token now. It is shown only once."
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("MindPulse watch pairing error:", error);
    return NextResponse.json({ error: "Could not pair the watch." }, { status: 500 });
  }
}
