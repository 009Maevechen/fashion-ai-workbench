import { NextResponse } from "next/server";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { getProject } from "@/lib/db";
import { localImage } from "@/lib/ai/storage";
import { safeSegment } from "@/lib/ai/validators";
import { createPoseTemplateGroup } from "@/lib/pose-library";
import { archivePoseGroup } from "@/lib/pose-archive";
import { durableWriteFile } from "@/lib/durable-json";
import { runtimeVisualReferenceDir } from "@/lib/runtime-paths";
import {
  imageSha256,
  readVisualReferenceManifest,
  writeVisualReferenceManifest,
  type VisualReferenceImage,
  type VisualReferencePoseGroup,
} from "@/lib/visual-reference";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const inputSchema = z.object({ target: z.enum(["pose", "visual"]) });

function ensureSource(project: NonNullable<Awaited<ReturnType<typeof getProject>>>) {
  const source = project.sheinPoseReference;
  if (!source || source.savedImagePaths.length !== 3) throw new Error("当前商品还没有完整的 SHEIN 三姿势参考图");
  if (JSON.stringify(project.assets.poseReferenceImages || []) !== JSON.stringify(source.savedImagePaths))
    throw new Error("当前商品的姿势图已更换，请重新选择 SHEIN 候选");
  return source;
}

async function archivePose(project: NonNullable<Awaited<ReturnType<typeof getProject>>>) {
  const source = ensureSource(project);
  const descriptions = source.poseDescriptions.map((item, index) => item?.trim() || `姿势 ${index + 1}`) as [string, string, string];
  const result = await createPoseTemplateGroup({
    name: `${project.sku} · SHEIN 姿势参考`,
    description: `${source.productTitle}；${source.salesText}；拉美市场视觉优先，由用户选定后归档。`,
    productTypes: [project.productType],
    shotType: project.productType === "上衣" ? "upper_body" : "full_body",
    faceMode: "either",
    styleTags: ["SHEIN", "高销量", "拉美市场视觉"],
    platformTags: ["SHEIN"],
    displayFocus: [project.productType, "三种不同姿势", "商品展示"],
    sourceProjectId: project.id,
    images: source.savedImagePaths as [string, string, string],
    poseNames: ["姿势 01", "姿势 02", "姿势 03"],
    poseDescriptions: descriptions,
  });
  if (result.created) await archivePoseGroup(result.group).catch(() => {});
  return result;
}

async function archiveVisual(project: NonNullable<Awaited<ReturnType<typeof getProject>>>) {
  const source = ensureSource(project);
  const productId = source.productUrl.match(/-p-(\d+)\.html/)?.[1] || crypto.createHash("sha1").update(source.productUrl).digest("hex").slice(0, 12);
  const folderName = safeSegment(`SHEIN-${project.sku}-${productId}`);
  const root = runtimeVisualReferenceDir();
  const folder = path.resolve(root, folderName);
  if (!folder.startsWith(path.resolve(root) + path.sep)) throw new Error("视觉参考库路径无效");
  await fs.mkdir(folder, { recursive: true });
  const now = new Date().toISOString();
  const manifest = await readVisualReferenceManifest();
  const previousByPath = new Map(manifest.images.map(item => [item.relativePath, item]));
  const records: VisualReferenceImage[] = [];
  for (let index = 0; index < source.savedImagePaths.length; index++) {
    const buffer = await localImage(source.savedImagePaths[index]);
    const jpeg = await sharp(buffer).rotate().jpeg({ quality: 94, mozjpeg: true }).toBuffer();
    const fileName = `pose0${index + 1}.jpg`;
    const relativePath = `${folderName}/${fileName}`;
    await durableWriteFile(path.join(folder, fileName), jpeg);
    const previous = previousByPath.get(relativePath);
    records.push({
      id: previous?.id || crypto.randomUUID(),
      relativePath,
      fileName,
      productType: project.productType,
      productSubtype: project.garmentProfile?.secondaryCategory || project.garmentProfile?.garmentType,
      poseType: source.poseDescriptions[index] || `姿势 ${index + 1}`,
      shotType: project.productType === "上衣" ? "上半身" : "全身",
      displayFocus: `${project.productType}商品展示`,
      styleTags: ["SHEIN", "高销量", "拉美市场视觉"],
      suitableProductTypes: [project.productType],
      source: source.productUrl,
      imageHash: imageSha256(jpeg),
      needsReview: false,
      recognizedAt: now,
    });
  }
  const previousGroup = manifest.poseGroups.find(group => group.folderRelativePath === folderName);
  const group: VisualReferencePoseGroup = {
    id: previousGroup?.id || crypto.randomUUID(),
    poseGroupId: previousGroup?.poseGroupId || `${project.sku}-SHEIN`,
    folderName,
    folderRelativePath: folderName,
    coverPath: records[0].relativePath,
    pose01Path: records[0].relativePath,
    pose02Path: records[1].relativePath,
    pose03Path: records[2].relativePath,
    productType: project.productType,
    productSubtype: project.garmentProfile?.secondaryCategory || project.garmentProfile?.garmentType,
    shotType: project.productType === "上衣" ? "上半身" : "全身",
    displayFocus: `${project.productType}版型与三姿势展示`,
    tags: "SHEIN,高销量,拉美市场视觉",
    source: source.productUrl,
    missingImages: [],
    needsReview: false,
    updatedAt: now,
  };
  await writeVisualReferenceManifest({
    ...manifest,
    images: [...manifest.images.filter(item => !item.relativePath.startsWith(`${folderName}/`)), ...records],
    poseGroups: [...manifest.poseGroups.filter(item => item.folderRelativePath !== folderName), group],
    updatedAt: now,
  });
  return { group, images: records };
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { target } = inputSchema.parse(await request.json());
    const project = await getProject((await params).id);
    if (!project) throw new Error("商品项目不存在");
    const result = target === "pose" ? await archivePose(project) : await archiveVisual(project);
    return NextResponse.json({ ok: true, target, result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "SHEIN 参考图归档失败" }, { status: 400 });
  }
}
