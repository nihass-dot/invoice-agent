import { NextResponse, type NextRequest } from "next/server";
import { getEnv, getServerEnv } from "@/lib/env";

/**
 * Says that this server runs and that its settings are right, and nothing about Supabase or Redis: a check that fails
 * when they are away would only get the web app restarted (spec 006 rule 17).
 */
export function GET(request: NextRequest) {
  // Reading the request keeps this from being answered once, at build time.
  request.headers.get("host");
  try {
    getEnv();
    getServerEnv();
  } catch {
    return answer("misconfigured", 503); // the error names settings, which are nobody else's business
  }
  return answer("ok", 200);
}

const answer = (status: string, code: number) =>
  NextResponse.json({ status }, { status: code, headers: { "Cache-Control": "no-store" } });
