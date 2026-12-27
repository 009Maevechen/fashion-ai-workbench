"use client";

import { useEffect, useState } from "react";
import type { Project, ProductType } from "@/lib/db";
import { CONFIRMED_DETAIL_KEYS, CONFIRMED_DETAIL_LABELS, CONFIRMED_GARMENT_FIELDS, confirmedGarmentCurrent, confirmedGarmentSource, confirmedGarmentSourceSignature, confirmedGarmentUsesCurrentPhoto, currentConfirmedGarmentAiDraft, suggestedConfirmedGarment, mergeConfirmedGarmentNotes, mergeGarmentAiDetails, type ConfirmedGarmentInput, type GarmentAiDetails } from "@/lib/confirmed-garment";
import { GARMENT_DETAIL_NOTE_MAX_LENGTH } from "@/lib/garment-detail-note";
import ColorCropper, { type CropRegion } from "./ColorCropper";

export default function ConfirmedGarmentEditor({ project: savedProject, onSaved, onNext, onDirtyChange }: { project: Project; onSaved: () => Promise<void>; onNext: () => void; onDirtyChange: (dirty: boolean) => void }) {
  const [projectWithCrops, setProjectWithCrops] = useState<Project>();
  const project = projectWithCrops || savedProject;
  const [initial] = useState(() => {
    const base = suggestedConfirmedGarment(project);
    return { base, merged: mergeConfirmedGarmentNotes(project, base) };
  });
  const [importBase, setImportBase] = useState(initial.base);
  const [draft, setDraft] = useState(initial.merged.spec);
  const [noteImport, setNoteImport] = useState(initial.merged);
  const [saving, setSaving] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [typeEdited, setTypeEdited] = useState(false);
  const [recognitionNotice, setRecognitionNotice] = useState<{ text: string; error?: boolean }>();
  const [changed, setChanged] = useState(initial.merged.added > 0 || initial.merged.conflicts.length > 0 || Boolean(currentConfirmedGarmentAiDraft(savedProject)));
  const [message, setMessage] = useState("");
  const [crop, setCrop] = useState<{
    key: (typeof CONFIRMED_DETAIL_KEYS)[number];
    region?: CropRegion;
    note: string;
    source: string;
  }>();
  const [cropError, setCropError] = useState("");
  const [mainCrop, setMainCrop] = useState<{ sourceImage: string; region?: CropRegion }>();
  const [mainCropError, setMainCropError] = useState("");
  const cropSource = project.assets.garmentEnhancedImage || project.assets.garmentImage;
  const source = confirmedGarmentSource(project);
  useEffect(() => { onDirtyChange(changed); }, [changed, onDirtyChange]);
  const current = confirmedGarmentCurrent(project);
  const importNotes = (base: ConfirmedGarmentInput, evidenceProject = project) => {
    const merged = mergeConfirmedGarmentNotes(evidenceProject, base, true);
    setImportBase(base); setDraft(merged.spec); setNoteImport(merged); setChanged(true); setMessage("");
  };
  const set = (patch: Partial<ConfirmedGarmentInput>) => {
    if (patch.detailKeys) { importNotes({ ...importBase, ...patch }); return; }
    setDraft(value => ({ ...value, ...patch })); setImportBase(value => ({ ...value, ...patch })); setChanged(true); setMessage("");
  };
  async function recognizeDetails(selection?: { sourceImage: string; region: CropRegion }) {
    if (!source || saving || recognizing) return;
    setRecognizing(true);
    setMessage("");
    setRecognitionNotice(undefined);
    setMainCropError("");
    try {
      const response = await fetch(`/api/projects/${project.id}/confirmed-garment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          detailKeys: draft.detailKeys,
          revision: savedProject.confirmedGarmentSpec?.revision || 0,
          sourceSignature: confirmedGarmentSourceSignature(project, draft.detailKeys),
          crop: selection,
        }),
      });
      const result = await response.json() as { details?: GarmentAiDetails; project?: Project; elapsedMs?: number; cached?: boolean; error?: string };
      if (!response.ok || !result.details) throw new Error(result.error || "服装产品详情识别失败");
      const evidenceProject = result.project || project;
      const patch = mergeGarmentAiDetails(draft, result.details, !typeEdited &&
        !confirmedGarmentUsesCurrentPhoto(evidenceProject) && !project.garmentProfile?.classificationConfirmed);
      if (result.project) { setProjectWithCrops(result.project); setMainCrop(undefined); setChanged(true); }
      const timeHint = typeof result.elapsedMs === "number"
        ? result.cached ? "（命中缓存）" : `（耗时 ${(result.elapsedMs / 1000).toFixed(1)} 秒）`
        : "";
      if (Object.keys(patch).length) {
        set(patch);
        setRecognitionNotice({ text: `AI 已精准补填 ${Object.keys(patch).length} 项资料${timeHint}，请核对后确认保存。` });
      } else {
        setRecognitionNotice({ text: `识别完成${timeHint}，没有新的空白项可补填。` });
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : "服装产品详情识别失败";
      if (selection) setMainCropError(text);
      else setRecognitionNotice({ text, error: true });
    } finally {
      setRecognizing(false);
    }
  }
  async function saveCrop() {
    if (!crop?.region || saving) return;
    const detailKeys = [...new Set([...draft.detailKeys, crop.key])];
    if (detailKeys.length > 8) {
      setCropError("本次最多选用 8 张特写，请先取消一张勾选。");
      return;
    }
    setSaving(true);
    setCropError("");
    try {
      const response = await fetch(`/api/projects/${project.id}/detail-assets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assetKey: crop.key,
          sourceImage: crop.source,
          boundingBox: crop.region,
          note: crop.note,
        }),
      });
      const result = await response.json() as { project?: Project; error?: string };
      if (!response.ok || !result.project) throw new Error(result.error || "特写保存失败");
      setProjectWithCrops(result.project);
      importNotes({ ...importBase, detailKeys }, result.project);
      setCrop(undefined);
      setMessage("已保存并勾选这张特写。请确认整份服装资料后用于换装和质检。");
    } catch (error) {
      setCropError(error instanceof Error ? error.message : "特写保存失败");
    } finally {
      setSaving(false);
    }
  }
  async function confirm() {
    setSaving(true); setMessage("");
    try {
      const response = await fetch(`/api/projects/${project.id}/confirmed-garment`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spec: draft, revision: savedProject.confirmedGarmentSpec?.revision || 0, sourceSignature: confirmedGarmentSourceSignature(project, draft.detailKeys), detailNotesSignature: noteImport.signature }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "保存失败");
      await onSaved(); setChanged(false); setMessage("已确认，换装和质检共用这份资料。");
    } catch (error) { setMessage(error instanceof Error ? error.message : "保存失败"); }
    finally { setSaving(false); }
  }
  return <section className="card confirmed-garment-editor">
    <div className="panel-head confirmed-garment-heading">
      <div><h2>服装确认资料 · 唯一正式版本</h2><small>每件事只填一次。空着的项目按产品图判断，不让 AI 编造尺寸或工艺。</small></div>
      <div className="actions confirmed-garment-heading-actions">
        <button type="button" className="secondary" disabled={!source || saving || recognizing || Boolean(crop || mainCrop)} onClick={() => void recognizeDetails()}>
          {recognizing ? "正在填写资料…" : "AI 填写资料"}
        </button>
        <span className={`badge ${current && !changed ? "success" : "wait"}`}>{changed ? "修改待确认" : current ? project.confirmedGarmentSpec?.origin === "new_photo" ? "按新产品图识别" : `已确认 · 第${project.confirmedGarmentSpec?.revision}版` : project.confirmedGarmentSpec ? "素材变化，需重新确认" : "草稿，待你确认"}</span>
      </div>
    </div>
    {recognizing && <p className="notice" role="status">正在根据本次产品图和已选特写识别服装细节…</p>}
    {recognitionNotice && <p className={`notice${recognitionNotice.error ? " warning" : ""}`} role={recognitionNotice.error ? "alert" : "status"}>{recognitionNotice.text}</p>}
    {project.contentReview?.localStatus !== "approved" && <p className="notice warning">商品内容审核尚待确认。核对本页产品图后，请到下方 <a href="#content-review">商品内容审核与模型政策</a> 保存审核结论；这项审核与服装细节确认分别保存。</p>}
    <div className="confirmed-garment-grid">
      <div><b>本次产品依据</b>{source ? <img className="confirmed-garment-source" src={source} alt="本次服装产品依据"/> : <p>请展开下方素材管理，先上传产品图。</p>}
        {cropSource && <div className="actions"><button type="button" className="secondary" disabled={saving || recognizing || Boolean(crop || mainCrop)} onClick={() => {
          setMainCropError(""); setMainCrop({ sourceImage: cropSource, region: project.assets.garmentCropRegion });
        }}>框选本次服装</button></div>}
        <small>拼图含多个颜色或搭配服饰时，先框选本次要识别的一件或一套。</small></div>
      <fieldset className="confirmed-garment-fields" aria-label="服装详情" disabled={recognizing}>
        <label className="field">服装类型<select value={draft.productType} onChange={e => { setTypeEdited(true); set({ productType: e.target.value as ProductType }); }}>{["上衣", "裤装", "连衣裙", "半身裙", "套装"].map(type => <option key={type}>{type}</option>)}</select></label>
        <label className="field">整件纽扣总数<input type="number" min={0} max={999} value={draft.buttonCount ?? ""} placeholder="看不清留空；无纽扣填0" onChange={e => set({ buttonCount: e.target.value === "" ? undefined : Number(e.target.value) })}/></label>
        {CONFIRMED_GARMENT_FIELDS.map(([key, label]) => <label className="field" key={key}>{label}{["hem", "construction", "material"].includes(key)
          ? <textarea rows={2} maxLength={180} value={draft[key]} placeholder="可不填，以图片为准" onChange={e => set({ [key]: e.target.value })}/>
          : <input maxLength={180} value={draft[key]} placeholder="可不填，以图片为准" onChange={e => set({ [key]: e.target.value })}/>}</label>)}
        <label className="field confirmed-garment-wide">其他必须保留的细节<textarea rows={4} maxLength={600} value={draft.notes} placeholder="只写上面没有说过的内容；不要重复扣子数量等已填项目" onChange={e => set({ notes: e.target.value })}/></label>
      </fieldset>
    </div>
    {noteImport.added > 0 && <p className="notice" role="status">已从本次选用的已确认素材整理 {noteImport.added} 条说明，重复内容已合并到上方栏目。确认保存后生效；综合细节中的自然衣褶可以随姿势变化。</p>}
    {noteImport.conflicts.length > 0 && <section className="notice warning" aria-label="素材说明待核对"><b>{noteImport.conflicts.length} 条说明暂未合并</b><small>请对照图片修改上方对应栏目，或保留当前标准，再标记已核对。未合并的文字不会进入生成。</small>{noteImport.conflicts.map((conflict, index) => <div key={`${conflict.source}:${conflict.text}`}>
      <p><b>{conflict.source} · {conflict.field === "buttonCount" ? "纽扣总数" : conflict.field === "notes" ? "其他细节" : CONFIRMED_GARMENT_FIELDS.find(([key]) => key === conflict.field)?.[1]}</b>：{conflict.reason}</p>
      <p>当前填写：{conflict.current || "空白"}；素材说明：{conflict.text}</p>
      <button type="button" className="secondary" disabled={recognizing} onClick={() => { setNoteImport(value => ({ ...value, conflicts: value.conflicts.filter((_, i) => i !== index) })); setChanged(true); }}>已核对，采用上方填写内容</button>
    </div>)}</section>}
    <details className="studio-disclosure"><summary>本次使用的特写 · {draft.detailKeys.length} 张</summary><small>勾选并确认的特写用于换装和质检。可从产品图直接框选领口下方、门襟等局部。</small><div className="confirmed-reference-list">{CONFIRMED_DETAIL_KEYS.filter(key => project.assets[key]).map(key => {
      const pending = project.assetEvidence?.[key]?.source === "ai_crop" && !project.assetEvidence[key]?.confirmed;
      return <label key={key}><input type="checkbox" checked={draft.detailKeys.includes(key)} disabled={pending || recognizing} onChange={e => set({ detailKeys: e.target.checked ? [...draft.detailKeys, key] : draft.detailKeys.filter(item => item !== key) })}/><img src={project.assets[key]} alt={CONFIRMED_DETAIL_LABELS[key]}/><span>{CONFIRMED_DETAIL_LABELS[key]}{pending ? "（先到素材管理核对）" : ""}</span></label>;
    })}</div><div className="actions">
      <button type="button" className="secondary" disabled={saving || recognizing || !cropSource} onClick={() => {
        if (!cropSource) return;
        setCropError("");
        setCrop({ key: "necklineCloseupImage", note: "", source: cropSource });
      }}>从产品图框选特写</button>
      <button type="button" className="secondary" disabled={recognizing} onClick={() => importNotes(importBase)}>重新整理已选素材说明</button>
    </div></details>
    {mainCrop && <div className="reference-crop-dialog-backdrop">
      <section className="reference-crop-dialog" role="dialog" aria-modal="true" aria-label="框选本次服装">
        <div className="panel-head"><h2>框选本次服装</h2><button type="button" className="settings-dialog-close compact-close" aria-label="关闭框选" disabled={recognizing} onClick={() => setMainCrop(undefined)}>×</button></div>
        <small>请框住目标款式的完整轮廓，避开其他颜色和搭配服饰。</small>
        <ColorCropper src={mainCrop.sourceImage} region={mainCrop.region} label="拖动框选本次服装" onChange={region => { if (!recognizing) setMainCrop(value => value && { ...value, region }); }}/>
        {mainCropError && <p className="notice warning" role="alert">{mainCropError}</p>}
        <div className="reference-crop-actions"><button type="button" className="secondary" disabled={recognizing} onClick={() => setMainCrop(undefined)}>取消</button>
          <button type="button" className="primary" disabled={recognizing || !mainCrop.region || mainCrop.region.width < .01 || mainCrop.region.height < .01}
            onClick={() => mainCrop.region && void recognizeDetails({ sourceImage: mainCrop.sourceImage, region: mainCrop.region })}>{recognizing ? "AI 正在识别…" : "用这件服装填写资料"}</button></div>
      </section>
    </div>}
    {crop && <div className="reference-crop-dialog-backdrop">
      <section className="reference-crop-dialog" role="dialog" aria-modal="true" aria-label="从产品图框选特写">
        <div className="panel-head">
          <h2>从产品图框选特写</h2>
          <button type="button" className="settings-dialog-close compact-close" aria-label="关闭框选" disabled={saving} onClick={() => setCrop(undefined)}>×</button>
        </div>
        <label className="field">特写部位
          <select value={crop.key} disabled={saving} onChange={event => {
            const key = event.target.value as typeof crop.key;
            setCrop({ ...crop, key });
            setCropError("");
          }}>
            {CONFIRMED_DETAIL_KEYS.map(key => <option key={key} value={key}>{CONFIRMED_DETAIL_LABELS[key]}{project.assets[key] ? "（已有图片）" : ""}</option>)}
          </select>
        </label>
        {crop.key === "necklineCloseupImage" && <small>建议把领片、领口下方开口、第一颗扣子和相连的裁片一起框入。</small>}
        <ColorCropper src={crop.source} label="拖动框选服装细节" onChange={region => setCrop(value => value && { ...value, region })}/>
        <label className="field">这处需要保留的设计（可选）
          <textarea rows={2} maxLength={GARMENT_DETAIL_NOTE_MAX_LENGTH} disabled={saving} value={crop.note} onChange={event => setCrop({ ...crop, note: event.target.value })} placeholder="例如：翻领下接窄开口，门襟左片压住右片"/>
        </label>
        {cropError && <p className="notice warning" role="alert">{cropError}</p>}
        <div className="reference-crop-actions">
          <button type="button" className="secondary" disabled={saving} onClick={() => setCrop(undefined)}>取消</button>
          <button type="button" className="primary" disabled={saving || !crop.region || crop.region.width < 0.01 || crop.region.height < 0.01} onClick={() => void saveCrop()}>
            {saving ? "保存中…" : project.assets[crop.key] ? "替换此特写并选用" : "保存特写并选用"}
          </button>
        </div>
      </section>
    </div>}
    {!project.confirmedGarmentSpec && <p className="notice">现有识别只帮你填了草稿。请对照实物核对，确认后才用于新换装。</p>}
    {message && <p role="status" className="notice">{message}</p>}
    <div className="actions"><button type="button" className="primary" disabled={saving || recognizing || noteImport.conflicts.length > 0 || !source || (current && !changed)} onClick={() => void confirm()}>{saving ? "保存中…" : "确认并保存这一份资料"}</button><button type="button" className="secondary" disabled={!current || changed || saving || recognizing} onClick={onNext}>进入换装</button></div>
  </section>;
}
