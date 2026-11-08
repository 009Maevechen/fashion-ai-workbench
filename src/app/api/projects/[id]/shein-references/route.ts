import crypto from "node:crypto";
import sharp from "sharp";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject, updateProjectWith } from "@/lib/db";
import { downloadAllowlistedImage, moveFileToTrash, saveOutput, toDataUrl } from "@/lib/ai/storage";
import { resolveProductAnalysisModel } from "@/lib/ai/provider-settings";
import { requestVisionJson } from "@/lib/ai/vision-chat";
import { imageSourceVersions } from "@/lib/image-sources";
import { invalidateForAssetChange } from "@/lib/workflow";

export const dynamic = "force-dynamic";

const galleryImage = z.object({
  view: z.number().int().positive(), original: z.string().url().max(1200),
  fallback: z.string().url().max(1200), alt: z.string().max(500),
});
const inputSchema = z.object({
  sourceGarmentImage: z.string().min(1).max(1200),
  productUrl: z.string().url().max(1500), productTitle: z.string().min(5).max(500),
  query: z.string().min(3).max(160),
  salesText: z.string().max(80),
  observedAt: z.string().datetime(), gallery: z.array(galleryImage).min(3).max(8),
  templateSize: z.union([z.literal(3), z.literal(4)]).optional().default(3),
});
const selectionSchema = z.object({
  indices: z.array(z.number().int().min(1).max(8)).min(3).max(4),
  descriptions: z.array(z.string().min(2).max(120)).min(3).max(4),
});
const patchSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("confirm") }),
  z.object({ action: z.literal("setLock"), slotIndex: z.number().int().min(0).max(3), locked: z.boolean() }),
  z.object({ action: z.literal("syncSlot"), slotIndex: z.number().int().min(0).max(3), imagePath: z.string().startsWith("/api/files/") }),
]);

const SHEIN_RIGHTS = "外部 SHEIN 商品图，仅作为姿势与市场视觉参考；来源与使用授权以原商品页规则为准，不标记为自有素材。";
const MANUAL_RIGHTS = "用户手动上传素材；使用授权由上传者确认，不标记为 SHEIN 或工作台自有素材。";

function assertSheinProductUrl(raw: string) {
  const url = new URL(raw);
  if (url.origin !== "https://us.shein.com" || !/-p-\d+\.html$/.test(url.pathname))
    throw new Error("商品链接不是 SHEIN 官方商品页");
}
function assertSheinImageUrl(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.hostname !== "img.ltwebstatic.com" ||
    !/\.(?:jpe?g|png|webp|avif)$/i.test(url.pathname))
    throw new Error("图片不是 SHEIN 官方图片资源");
  return url.toString();
}

async function downloadGalleryImage(image: z.infer<typeof galleryImage>) {
  const sources = [...new Set([image.original, image.fallback].map(assertSheinImageUrl))];
  let lastError: unknown;
  for (const source of sources) {
    try {
      const downloaded = await downloadAllowlistedImage(source, ["img.ltwebstatic.com"]);
      const metadata = await sharp(downloaded.buffer).metadata();
      if ((metadata.width || 0) < 700 || (metadata.height || 0) < 700)
        throw new Error("主图清晰度不足");
      return { buffer: downloaded.buffer, source, view: image.view };
    } catch (error) { lastError = error; }
  }
  throw new Error(`SHEIN 第 ${image.view} 张主图无法下载：${lastError instanceof Error ? lastError.message : "未知错误"}`);
}

async function contactSheet(images: Array<{ buffer: Buffer }>) {
  const tileWidth = 320, tileHeight = 440;
  const layers: sharp.OverlayOptions[] = [];
  for (let index = 0; index < images.length; index++) {
    const x = (index % 3) * tileWidth, y = Math.floor(index / 3) * tileHeight;
    layers.push({ input: await sharp(images[index].buffer).resize(300, 400, { fit: "contain", background: "white" }).jpeg({ quality: 78 }).toBuffer(), left: x + 10, top: y + 30 });
    layers.push({ input: Buffer.from(`<svg width="320" height="28"><rect width="320" height="28" fill="white"/><text x="12" y="21" font-family="sans-serif" font-size="20" fill="black">${index + 1}</text></svg>`), left: x, top: y });
  }
  return sharp({ create: { width: 960, height: Math.ceil(images.length / 3) * tileHeight, channels: 3, background: "white" } })
    .composite(layers).jpeg({ quality: 82 }).toBuffer();
}

async function selectPoseImages(images: Array<{ buffer: Buffer }>, category: string, count: 3 | 4) {
  const runtime = await resolveProductAnalysisModel();
  const sheet = await contactSheet(images);
  const response = await requestVisionJson(runtime, toDataUrl(sheet),
    "你是服装电商主图审核员。只根据编号图片判断人物姿势和展示角度。",
    count === 4
      ? `目标服装类别：${category}。这些图片已经过模特图预筛。从编号 1 到 ${images.length} 的同一商品模特主图中挑选恰好 4 张生产参考。第1张应最适合首次服装换装：人物主体清楚、服装区域完整、遮挡少，优先正面或自然站姿。第2至4张优先选择明显不同且适合展示该类服装的姿势或视角；如姿势差异有限，也必须从这些已确认的同商品模特主图中选择最清晰的剩余图片并补足 4 张。返回 JSON：{"indices":[1,2,3,4],"descriptions":["换装模特参考","姿势说明1","姿势说明2","姿势说明3"]}。indices 为图片上显示的 1 开始编号。`
      : `目标服装类别：${category}。从编号 1 到 ${images.length} 的同一商品主图中挑选恰好 3 张模特照片，必须是三种明显不同且适合展示该类服装的姿势或视角。优先包含正面、背面或侧面、坐姿或行走等不同信息；排除局部细节、平铺、尺码图、视频封面、拼接图、重复或衣服严重遮挡的图。返回 JSON：{"indices":[1,2,3],"descriptions":["姿势说明1","姿势说明2","姿势说明3"]}。indices 为图片上显示的 1 开始编号，按输出姿势 01、02、03 排序。若不足三张合格照片，返回空数组，不要凑数。`);
  if (!response || typeof response !== "object" || !Array.isArray((response as { indices?: unknown }).indices) ||
    (response as { indices: unknown[] }).indices.length !== count)
    throw new Error(`SHEIN 商品没有${count === 4 ? "四张合格生产参考" : "三张足够不同的模特主图"}，可换商品重试或手动上传`);
  const chosen = selectionSchema.parse(response);
  if (chosen.indices.length !== count || chosen.descriptions.length !== count || new Set(chosen.indices).size !== count || chosen.indices.some(index => index > images.length))
    throw new Error(`SHEIN 商品没有${count === 4 ? "四张合格生产参考" : "三张足够不同的模特主图"}，可换商品重试或手动上传`);
  return chosen;
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const created: string[] = [];
  let committed = false;
  const projectId = (await params).id;
  try {
    const input = inputSchema.parse(await request.json());
    assertSheinProductUrl(input.productUrl);
    const project = await getProject(projectId);
    if (!project) throw new Error("商品项目不存在");
    if (!project.assets.garmentImage || project.assets.garmentImage !== input.sourceGarmentImage)
      throw new Error("产品图已更换，请重新查找 SHEIN 参考图");
    const gallery: Array<{ buffer: Buffer; source: string; view: number }> = [];
    for (const image of input.gallery) {
      try { gallery.push(await downloadGalleryImage(image)); }
      catch { /* 单张不可用时继续检查同一商品的其他主图。 */ }
    }
    if (gallery.length < input.templateSize) throw new Error(`SHEIN 商品不足${input.templateSize === 4 ? "四" : "三"}张可下载的高清主图，可换商品重试或手动上传`);
    const unique = [...new Map(gallery.map(item => [crypto.createHash("sha256").update(item.buffer).digest("hex"), item])).values()];
    if (unique.length < input.templateSize) throw new Error(`SHEIN 商品的主图重复，无法组成${input.templateSize === 4 ? "四图生产组" : "三种姿势"}`);
    const selection = await selectPoseImages(unique, project.garmentProfile?.primaryCategory || project.productType, input.templateSize);
    const picked = selection.indices.map(index => unique[index - 1]);
    for (let index = 0; index < picked.length; index++) {
      const jpeg = await sharp(picked[index].buffer).rotate().jpeg({ quality: 94 }).toBuffer();
      created.push(await saveOutput(project.sku, "pose-references", `shein-${Date.now()}-${index + 1}.jpg`, jpeg));
    }
    const now = new Date().toISOString();
    const oldImages = [
      ...(input.templateSize === 4 ? [project.assets.modelReferenceImage] : []),
      ...(project.assets.poseReferenceImages || []),
    ].filter(Boolean) as string[];
    const updated = await updateProjectWith(projectId, current => {
      if (current.assets.garmentImage !== input.sourceGarmentImage) throw new Error("产品图已更换，请重新查找 SHEIN 参考图");
      const fourImageMode = input.templateSize === 4;
      const poseImages = fourImageMode ? created.slice(1) : created;
      const poseSources = fourImageMode ? picked.slice(1) : picked;
      const poseDescriptions = fourImageMode ? selection.descriptions.slice(1) : selection.descriptions;
      const previousVersion = current.sheinPoseReference?.version || 0;
      const replaceLegacyModelAlias =
        fourImageMode &&
        Boolean(current.assets.modelReferenceImage) &&
        current.assets.modelImage === current.assets.modelReferenceImage;
      return {
        assets: { ...current.assets, ...(fourImageMode ? { modelReferenceImage: created[0] } : {}), ...(replaceLegacyModelAlias ? { modelImage: created[0] } : {}), poseReferenceImages: poseImages },
        assetImageVersions: { ...(current.assetImageVersions || {}), ...(fourImageMode ? { modelReferenceImage: imageSourceVersions(created[0], created[0]) } : {}), ...(replaceLegacyModelAlias ? { modelImage: imageSourceVersions(created[0], created[0]) } : {}), poseReferenceImages: poseImages.map(path => imageSourceVersions(path, path)) },
        poseReferenceInputs: poseImages.map((path, index) => ({
          id: crypto.randomUUID(), poseIndex: (index + 1) as 1 | 2 | 3, imagePath: path,
          description: poseDescriptions[index], createdAt: now, updatedAt: now,
        })),
        selectedPoseTemplateGroupId: undefined,
        poseTemplateSnapshot: undefined,
        sheinPoseReference: {
          productUrl: input.productUrl, productTitle: input.productTitle,
          searchQuery: input.query, salesText: input.salesText, observedAt: input.observedAt,
          sourceImageUrls: poseSources.map(item => item.source), savedImagePaths: poseImages,
          poseDescriptions,
          templateType: fourImageMode ? "production_4" : "pose_3",
          groupId: fourImageMode ? crypto.randomUUID() : current.sheinPoseReference?.groupId,
          version: previousVersion + 1,
          confirmedAt: undefined,
          usageRights: SHEIN_RIGHTS,
          ...(fourImageMode ? {
            modelReferencePath: created[0], modelSourceImageUrl: picked[0].source,
            productionImagePaths: created,
            productionSourceImageUrls: picked.map(item => item.source),
            slotLocks: [false, false, false, false],
            slotSources: picked.map(item => ({ kind: "shein" as const, sourceUrl: item.source, productUrl: input.productUrl, rightsNote: SHEIN_RIGHTS })),
          } : {}),
        },
        settings: { ...current.settings, pose: {
          ...(current.settings.pose || { mode: "standard", shotType: "全身", face: false, background: true, detailRequirements: "", poseInstructions: selection.descriptions, sourceMode: current.confirmedTryonImage ? "confirmed" : "standalone" }),
          referenceMode: "upload", poseInstructions: poseDescriptions,
        } },
      };
    });
    committed = true;
    if (input.templateSize === 4) await invalidateForAssetChange(projectId, "modelReferenceImage");
    await invalidateForAssetChange(projectId, "poseReferenceImages");
    for (const path of oldImages) if (path && path.startsWith("/api/files/") && !path.startsWith("/api/files/pose-library/") && !created.includes(path))
      await moveFileToTrash(path, projectId).catch(() => {});
    return NextResponse.json({ ok: true, images: created, source: updated.sheinPoseReference });
  } catch (error) {
    if (!committed && created.length) {
      for (const path of created) await moveFileToTrash(path, projectId).catch(() => {});
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : "SHEIN 姿势图导入失败" }, { status: 400 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const projectId = (await params).id;
    const input = patchSchema.parse(await request.json());
    const updated = await updateProjectWith(projectId, current => {
      const paths = [current.assets.modelReferenceImage || "", ...Array.from({ length: 3 }, (_, index) => current.assets.poseReferenceImages?.[index] || "")];
      const existing = current.sheinPoseReference;
      const now = new Date().toISOString();
      if (input.action === "confirm") {
        if (paths.some(path => !path)) throw new Error("请先准备完整的四张参考图");
      }
      if (input.action === "syncSlot" && paths[input.slotIndex] !== input.imagePath)
        throw new Error("参考图尚未完成持久化，请稍后重试");
      if (input.action === "setLock" && input.locked && !paths[input.slotIndex])
        throw new Error("空参考位不能锁定");
      const locks = Array.from({ length: 4 }, (_, index) => existing?.slotLocks?.[index] || false);
      if (input.action === "setLock") locks[input.slotIndex] = input.locked;
      const sources = Array.from({ length: 4 }, (_, index) => existing?.slotSources?.[index] || {
        kind: "manual" as const, rightsNote: MANUAL_RIGHTS,
      });
      if (input.action === "syncSlot") sources[input.slotIndex] = { kind: "manual", rightsNote: MANUAL_RIGHTS };
      const poseDescriptions = existing?.poseDescriptions?.length === 3
        ? existing.poseDescriptions
        : ["姿势 01", "姿势 02", "姿势 03"];
      return {
        sheinPoseReference: {
          productUrl: existing?.productUrl || "",
          productTitle: existing?.productTitle || "手动四图参考组",
          searchQuery: existing?.searchQuery || "",
          salesText: existing?.salesText || "",
          observedAt: existing?.observedAt || now,
          sourceImageUrls: sources.slice(1).map(item => item.sourceUrl || ""),
          savedImagePaths: paths.slice(1),
          poseDescriptions,
          templateType: "production_4" as const,
          groupId: existing?.groupId || crypto.randomUUID(),
          version: (existing?.version || 0) + (input.action === "syncSlot" ? 1 : 0),
          confirmedAt: input.action === "confirm" ? now : input.action === "syncSlot" ? undefined : existing?.confirmedAt,
          usageRights: existing?.usageRights || (existing?.productUrl ? SHEIN_RIGHTS : MANUAL_RIGHTS),
          modelReferencePath: paths[0],
          modelSourceImageUrl: sources[0]?.sourceUrl,
          productionImagePaths: paths,
          productionSourceImageUrls: sources.map(item => item.sourceUrl || ""),
          slotLocks: locks,
          slotSources: sources,
        },
      };
    });
    return NextResponse.json({ ok: true, source: updated.sheinPoseReference, images: updated.sheinPoseReference?.productionImagePaths || [] });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "参考组更新失败" }, { status: 400 });
  }
}
