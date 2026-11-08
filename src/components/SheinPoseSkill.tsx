"use client";

import { useEffect, useMemo, useState } from "react";
import type { Project, ProjectAssets } from "@/lib/db";
import { buildSheinReferenceSearch } from "@/lib/shein-reference-query";
import { thumbnailUrl } from "@/lib/image-url";
import LazyThumbnail from "@/components/workbench/LazyThumbnail";
import AssetUploadCard, { type LocalAsset } from "@/components/workbench/AssetUploadCard";

type FinderCandidate = {
  productUrl: string;
  productTitle: string;
  salesText: string;
  observedAt: string;
  gallery: Array<{ view: number; original: string; fallback: string; alt: string }>;
  categoryMatch?: "exact_type" | "similar_type";
  matchedTypeLabel?: string;
};
type FinderResult = { searchUrl: string; query: string; observedAt: string; candidates: FinderCandidate[]; usedSimilarFallback?: boolean };
type SavedSource = NonNullable<Project["sheinPoseReference"]>;
type Surface = "product" | "pose" | "visual" | "tryon";
type PersistAsset = (file: File | undefined, key: keyof ProjectAssets, name: string, index?: number) => Promise<string>;

function desktopFinder() {
  return (window as Window & {
    desktop?: { findSheinReferences?: (input: { query: string; category: string; subcategory?: string; garmentType?: string; length?: string; silhouette?: string; material?: string; fit?: string; minimumReferenceImages?: 3 | 4 }) => Promise<FinderResult> };
  }).desktop?.findSheinReferences;
}

function previewUrl(candidate: FinderCandidate) {
  const raw = candidate.gallery[0]?.fallback || candidate.gallery[0]?.original;
  return raw ? `/api/shein-references/image?url=${encodeURIComponent(raw)}` : "";
}
function fourImagePaths(project?: Project) {
  if (!project) return ["", "", "", ""];
  // 项目素材字段是生成 API 的唯一事实来源；参考组快照只保存版本与来源证据。
  // 这样清空或替换素材后不会把快照里的旧路径重新显示成当前可用图片。
  return [project.assets.modelReferenceImage || "", ...Array.from({ length: 3 }, (_, index) => project.assets.poseReferenceImages?.[index] || "")];
}

const surfaceCopy: Record<Surface, { eyebrow: string; title: string; description: string }> = {
  product: { eyebrow: "SHEIN 选品与姿势 Skill", title: "按商品图查找高销量姿势参考", description: "识别服装类型并给出三组 SHEIN 候选。选择一组后保存三张不同姿势主图，再按需要加入姿势参考库或视觉参考库。" },
  pose: { eyebrow: "SHEIN 参考来源", title: "从 SHEIN 补充姿势模板", description: "先比较三组同类高销量商品，再把选中的三张姿势图保存到项目和姿势参考库。" },
  visual: { eyebrow: "SHEIN 视觉来源", title: "从 SHEIN 补充视觉参考", description: "根据商品图查找三组同类商品，选择后可把三张姿势主图归档到视觉参考库。" },
  tryon: { eyebrow: "SHEIN 智能参考组", title: "四图参考组选择器", description: "按当前商品图与服装类型查找三组真实 SHEIN 候选；图1用于首次换装，图2–4会自动继承到三种姿势。" },
};

export default function SheinPoseSkill({ surface = "product", project, persistAsset, onProjectChanged }: {
  surface?: Surface;
  project?: Project;
  persistAsset?: PersistAsset;
  onProjectChanged?: () => Promise<void>;
}) {
  const productionMode = surface === "tryon";
  const [projects, setProjects] = useState<Project[]>(project ? [project] : []);
  const [projectId, setProjectId] = useState(project?.id || "");
  const [desktopReady, setDesktopReady] = useState(false);
  const [source, setSource] = useState<SavedSource | undefined>(project?.sheinPoseReference);
  const [images, setImages] = useState<string[]>(productionMode ? fourImagePaths(project) : project?.sheinPoseReference?.savedImagePaths || []);
  const [candidates, setCandidates] = useState<FinderCandidate[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState<"pose" | "visual" | "">("");
  const [archived, setArchived] = useState({ pose: false, visual: false });
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const copy = surfaceCopy[surface];
  const selectedProject = useMemo(() => project || projects.find(item => item.id === projectId), [project, projects, projectId]);
  const locks = Array.from({ length: 4 }, (_, index) => source?.slotLocks?.[index] || false);

  useEffect(() => {
    setDesktopReady(Boolean(desktopFinder()));
    if (project) return;
    fetch("/api/projects", { cache: "no-store" })
      .then(async response => {
        const data = await response.json();
        if (!response.ok || !Array.isArray(data)) throw new Error("商品项目加载失败");
        setProjects(data);
      })
      .catch(reason => setError(reason instanceof Error ? reason.message : "商品项目加载失败"));
  }, [project]);
  useEffect(() => {
    if (!project) return;
    setProjects([project]);
    setProjectId(project.id);
    setSource(project.sheinPoseReference);
    setImages(productionMode ? fourImagePaths(project) : project.sheinPoseReference?.savedImagePaths || []);
  }, [productionMode, project]);

  function chooseProject(id: string) {
    setProjectId(id); setStatus(""); setError(""); setCandidates([]); setSearchQuery(""); setArchived({ pose: false, visual: false });
    const selected = projects.find(project => project.id === id);
    const saved = selected?.sheinPoseReference;
    const current = saved && JSON.stringify(selected?.assets.poseReferenceImages || []) === JSON.stringify(saved.savedImagePaths);
    setSource(current ? saved : undefined);
    setImages(current ? saved.savedImagePaths : []);
  }

  async function currentProject() {
    if (!projectId) throw new Error("请先选择一个商品货号");
    const response = await fetch(`/api/projects/${projectId}`, { cache: "no-store" });
    const current = await response.json() as Project & { error?: string };
    if (!response.ok) throw new Error(current.error || "商品项目加载失败");
    if (!current.assets.garmentImage) throw new Error("这个商品还没有产品主图，请先在商品资料中保存图片");
    return current;
  }

  async function findCandidates() {
    let project = await currentProject();
    setStatus("正在识别服装类别…");
    const currentGarmentSource = project.assets.garmentEnhancedImage || project.assets.garmentImage;
    const classificationIsCurrent = project.garmentProfile?.sourceImage === currentGarmentSource;
    if (!project.garmentProfile?.primaryCategory || !project.garmentProfile?.secondaryCategory || !project.garmentProfile?.garmentType || (!project.garmentProfile?.classificationConfirmed && !classificationIsCurrent)) {
      const analyzed = await fetch(`/api/projects/${projectId}/product-analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force: !classificationIsCurrent }) });
      const data = await analyzed.json();
      if (!analyzed.ok) throw new Error(data.error || "服装分类失败");
      const refreshed = await fetch(`/api/projects/${projectId}`, { cache: "no-store" });
      project = await refreshed.json();
      if (!refreshed.ok) throw new Error("读取最新服装分类失败");
    }
    const search = buildSheinReferenceSearch({ productType: project.productType, garmentProfile: project.garmentProfile, attributes: project.profile?.attributes });
    setSearchQuery(search.query);
    setStatus(`正在查找三组同类 SHEIN 商品：${search.query}`);
    const input = {
      query: search.query,
      category: search.category,
      subcategory: search.subcategory,
      garmentType: search.garmentType,
      length: search.length,
      silhouette: search.silhouette,
      material: search.material,
      fit: search.fit,
      minimumReferenceImages: (productionMode ? 4 : 3) as 3 | 4,
    };
    const find = desktopFinder();
    let found: FinderResult;
    if (find) found = await find(input);
    else {
      const searched = await fetch("/api/shein-references/find", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const result = await searched.json() as FinderResult & { error?: string };
      if (!searched.ok) throw new Error(result.error || "SHEIN 找图失败");
      found = result;
    }
    if (!Array.isArray(found.candidates) || found.candidates.length < 3) throw new Error("SHEIN 没有返回三组可选商品，请重新查找或改为手动上传");
    setStatus(`正在检查每组是否至少包含${productionMode ? "四" : "三"}张可用模特主图…`);
    const validatedResponse = await fetch("/api/shein-references/validate-candidates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidates: found.candidates, count: productionMode ? 4 : 3 }),
    });
    const validated = await validatedResponse.json() as { candidates?: FinderCandidate[]; error?: string };
    if (!validatedResponse.ok || !Array.isArray(validated.candidates) || validated.candidates.length < 3)
      throw new Error(validated.error || "没有找到三组都包含足够模特主图的同类或相似商品，请重新查找或手动上传");
    const visibleCandidates = validated.candidates.slice(0, 3);
    setCandidates(visibleCandidates);
    const similarCount = visibleCandidates.filter(candidate => candidate.categoryMatch === "similar_type").length;
    setStatus(similarCount
      ? `已找到三组含完整模特参考的候选：严格同类型优先，其中 ${similarCount} 组为同核心服装类型的相似款；无模特商品图已排除`
      : "已找到三组与原产品图严格同类型且含完整模特参考的候选；无模特商品图已排除");
  }

  async function importCandidate(candidate: FinderCandidate) {
    const current = await currentProject(), count = productionMode ? 4 : 3;
    setStatus(`正在从“${candidate.productTitle}”挑选并保存${count === 4 ? "四图生产组" : "三张不同姿势主图"}…`);
    const imported = await fetch(`/api/projects/${projectId}/shein-references`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...candidate, query: searchQuery, sourceGarmentImage: current.assets.garmentImage, templateSize: count }) });
    const result = await imported.json();
    if (!imported.ok) throw new Error(result.error || "SHEIN 主图导入失败");
    setSource(result.source); setImages(result.images); setCandidates([]); setArchived({ pose: false, visual: false });
    setStatus(productionMode ? "四张参考图已持久化保存。请逐图检查、按需替换或锁定，然后确认参考组" : "三张参考图已保存到当前商品。可继续加入姿势参考库或视觉参考库");
    await onProjectChanged?.();
    if (!project) setProjects(previous => previous.map(item => item.id === projectId ? { ...item, sheinPoseReference: result.source, assets: { ...item.assets, poseReferenceImages: result.source.savedImagePaths } } : item));
  }

  async function patchGroup(body: unknown) {
    const response = await fetch(`/api/projects/${projectId}/shein-references`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "参考组更新失败");
    setSource(result.source); setImages(result.images); await onProjectChanged?.();
    return result;
  }
  async function replaceSlot(index: number, asset: LocalAsset) {
    if (!persistAsset) throw new Error("当前页面不支持上传替换");
    if (locks[index]) throw new Error(`图${index + 1}已锁定，请先解锁`);
    const url = index === 0
      ? await persistAsset(asset.file, "modelReferenceImage", "shein-model-reference")
      : await persistAsset(asset.file, "poseReferenceImages", `shein-pose-reference-${index}`, index - 1);
    await patchGroup({ action: "syncSlot", slotIndex: index, imagePath: url });
    setStatus(`图${index + 1}已用手动上传素材替换；来源已标记为用户上传`);
  }
  async function setLock(index: number, locked: boolean) {
    await patchGroup({ action: "setLock", slotIndex: index, locked });
    setStatus(`图${index + 1}已${locked ? "锁定" : "解锁"}`);
  }
  async function confirmGroup() {
    const result = await patchGroup({ action: "confirm" });
    setStatus(`四图参考组已确认并关联当前 SKU · 版本 ${result.source.version}`);
  }

  async function archive(target: "pose" | "visual") {
    if (!projectId || images.length !== 3) return;
    setArchiveBusy(target); setError("");
    try {
      const response = await fetch(`/api/projects/${projectId}/shein-references/archive`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "参考图归档失败");
      setArchived(current => ({ ...current, [target]: true }));
      setStatus(target === "pose" ? "已加入姿势参考库，可供其他商品复用" : "已加入视觉参考库并建立索引");
      window.dispatchEvent(new CustomEvent("shein-reference:archived", { detail: { target } }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "参考图归档失败"); }
    finally { setArchiveBusy(""); }
  }

  async function action(work: () => Promise<void>) {
    setBusy(true); setError(""); setStatus("");
    try { await work(); } catch (reason) { setStatus(""); setError(reason instanceof Error ? reason.message : "SHEIN 找图失败"); } finally { setBusy(false); }
  }

  return <section className={`card shein-reference-skill${productionMode ? " shein-production-group" : ""}`} aria-labelledby={`shein-pose-skill-title-${surface}`}>
    <div className="panel-head"><div><span className="eyebrow">{copy.eyebrow}</span><h2 id={`shein-pose-skill-title-${surface}`}>{copy.title}</h2><p>{copy.description}</p></div><span className="badge success">真实来源 · 拉美市场视觉优先</span></div>
    <div className="notice shein-style-policy">先找与原产品图严格同类型的候选；不足三组时，补充同核心服装类型的相似款。不同服装大类及明确冲突的裙型、裤型、上衣类型或长短款仍会排除；没有足够真人模特主图的白底单品商品也不会进入候选。销量只用于同匹配层级内排序，不设硬性销量门槛。其次优先深发、暖色调、拉美都市或度假电商构图；只判断画面风格，不根据外观断言模特真实族裔。SHEIN 图片保留外部来源，不标记为自有素材。</div>
    <div className="inventory-toolbar">
      {project ? <div className="selected-template-note"><b>当前 SKU：</b>{project.sku} · {project.productName}</div> : <label className="field">商品货号<select value={projectId} onChange={event => chooseProject(event.target.value)} disabled={busy}><option value="">选择商品货号</option>{projects.map(item => <option key={item.id} value={item.id}>{item.sku} · {item.productName}</option>)}</select></label>}
      <button className="primary" type="button" disabled={busy || !projectId} onClick={() => void action(findCandidates)}>{busy ? "正在处理…" : "查找三组 SHEIN 候选"}</button>
    </div>
    {!desktopReady && <div className="notice">网页工作台会在后台启动本机 SHEIN 查找窗口；只有遇到安全验证时才会显示窗口。</div>}
    {selectedProject && !selectedProject.assets.garmentImage && <div className="notice">当前商品还没有产品主图，请先保存商品图。SHEIN 不可用时仍可在下方手动上传四张参考图。</div>}
    {status && <div className="notice" role="status">{status}</div>}{error && <div className="error" role="alert">{error}</div>}
    {candidates.length === 3 && <div className="shein-candidate-grid" aria-label="SHEIN 候选商品">{candidates.map((candidate, index) => <article className="shein-candidate-card" key={candidate.productUrl}><a href={candidate.productUrl} target="_blank" rel="noreferrer" className="shein-candidate-image">{previewUrl(candidate) ? <img src={previewUrl(candidate)} alt={`候选 ${index + 1}：${candidate.productTitle}`} /> : <span>暂无预览</span>}<b>{String.fromCharCode(65 + index)}</b></a><div className="shein-candidate-copy"><div className="shein-candidate-badges"><span className="badge success">{candidate.salesText || "页面未显示销量"}</span><span className="badge">{candidate.categoryMatch === "similar_type" ? "原图相似类型" : "原图严格同类型"}{candidate.matchedTypeLabel ? ` · ${candidate.matchedTypeLabel}` : ""}</span></div><h3>{candidate.productTitle}</h3><small>同款主图 {candidate.gallery.length} 张 · <a href={candidate.productUrl} target="_blank" rel="noreferrer">查看来源</a></small><button className="primary" disabled={busy} onClick={() => void action(() => importCandidate(candidate))}>选择这组并保存{productionMode ? "四图" : "三张"}</button></div></article>)}</div>}
    {productionMode ? <>
      <div className="production-reference-meta"><div><b>{source?.confirmedAt ? "已确认换装参考组" : "四图生产参考"}</b>{source?.groupId && <small>组 ID {source.groupId} · 版本 {source.version || 1}</small>}</div>{source?.productUrl ? <a href={source.productUrl} target="_blank" rel="noreferrer">来源：{source.productTitle}</a> : <span>{source ? "手动参考组" : "可直接手动上传，无需等待 SHEIN 搜索"}</span>}</div>
      <div className="production-reference-grid">{Array.from({ length: 4 }, (_, index) => {
        const url = images[index] || "", slotSource = source?.slotSources?.[index];
        return <div className={`production-reference-slot${locks[index] ? " is-locked" : ""}`} key={index}>
          <AssetUploadCard label={index === 0 ? "图1 · 首次换装模特" : `图${index + 1} · 姿势 ${String(index).padStart(2, "0")}`} description={index === 0 ? "换装人物、姿势与场景参考" : `自动继承为三姿势第 ${index} 张参考`} value={{ url, name: slotSource?.kind === "manual" ? "用户上传参考" : url ? "SHEIN 外部参考" : undefined, status: url ? "saved" : "idle" }} disabled={locks[index] || busy} onChange={asset => void action(() => replaceSlot(index, asset))} onPreview={() => url && window.open(url, "_blank", "noopener,noreferrer")} />
          <div className="production-slot-footer"><small>{slotSource?.kind === "manual" ? "来源：用户上传（授权由上传者确认）" : slotSource?.sourceUrl ? "来源：SHEIN 商品主图" : "尚未设置来源"}</small><button type="button" className={locks[index] ? "secondary" : "text-button"} disabled={busy || !url} onClick={() => void action(() => setLock(index, !locks[index]))}>{locks[index] ? "解除锁定" : "锁定此图"}</button></div>
        </div>;
      })}</div>
      <div className="actions shein-confirm-actions"><span>{source?.usageRights || "外部素材保留原始来源；手动上传素材由上传者确认授权。"}</span><button className="primary" type="button" disabled={busy || images.length !== 4 || images.some(item => !item) || Boolean(source?.confirmedAt)} onClick={() => void action(confirmGroup)}>{source?.confirmedAt ? "参考组已确认" : "确认四图参考组"}</button></div>
    </> : <>
      {source && <div className="selected-template-note">来源：<a href={source.productUrl} target="_blank" rel="noreferrer">{source.productTitle}</a>{` · ${source.salesText} · 查找于 ${new Date(source.observedAt).toLocaleString("zh-CN")}`}{projectId && <> · <a href={`/projects/${projectId}/pose`}>在三种姿势中查看</a></>}</div>}
      {images.length === 3 && <><div className="pose-reference-grid">{images.map((url, index) => <a href={url} target="_blank" rel="noreferrer" key={url} aria-label={`查看 SHEIN 姿势参考图 ${index + 1}`}><LazyThumbnail src={thumbnailUrl(url, 360)} alt={`SHEIN 姿势参考图 ${index + 1}`} style={{ width: "100%", maxWidth: 260, aspectRatio: "3 / 4", objectFit: "cover", borderRadius: 12 }} /><span>姿势 {String(index + 1).padStart(2, "0")}{source?.poseDescriptions[index] ? ` · ${source.poseDescriptions[index]}` : ""}</span></a>)}</div><div className="actions shein-archive-actions"><button className={surface === "pose" ? "primary" : "secondary"} disabled={Boolean(archiveBusy) || archived.pose} onClick={() => void archive("pose")}>{archiveBusy === "pose" ? "正在保存…" : archived.pose ? "已加入姿势参考库" : "加入姿势参考库"}</button><button className={surface === "visual" ? "primary" : "secondary"} disabled={Boolean(archiveBusy) || archived.visual} onClick={() => void archive("visual")}>{archiveBusy === "visual" ? "正在保存…" : archived.visual ? "已加入视觉参考库" : "加入视觉参考库"}</button></div></>}
    </>}
  </section>;
}
