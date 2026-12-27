import { NextResponse } from "next/server";
import { fetchReferenceLinksForWorkbench } from "@/lib/table-sku-lookup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      links?: string[] | string;
      sku?: string;
    };
    const rawLinks = Array.isArray(body.links)
      ? body.links
      : typeof body.links === "string"
        ? body.links.split(/[\r\n,，]+/)
        : [];
    const cleaned = rawLinks.map((s) => s.trim()).filter(Boolean);
    if (!cleaned.length) {
      return NextResponse.json({ error: "请先粘贴至少一条图片链接或 SHEIN 商品页链接" }, { status: 400 });
    }
    const result = await fetchReferenceLinksForWorkbench(cleaned, body.sku?.trim() || "REF");
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "拉取参考链接失败" },
      { status: 400 },
    );
  }
}
