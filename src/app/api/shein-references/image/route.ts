import { NextResponse } from "next/server";
import { downloadAllowlistedImage } from "@/lib/ai/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HOSTS = ["img.ltwebstatic.com"] as const;

export async function GET(request: Request) {
  try {
    const raw = new URL(request.url).searchParams.get("url") || "";
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || !HOSTS.includes(parsed.hostname as (typeof HOSTS)[number]))
      throw new Error("不支持的 SHEIN 图片地址");
    const image = await downloadAllowlistedImage(parsed.toString(), HOSTS);
    return new NextResponse(new Uint8Array(image.buffer), {
      headers: {
        "Content-Type": image.mime || "image/jpeg",
        "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "SHEIN 图片读取失败" }, { status: 400 });
  }
}
