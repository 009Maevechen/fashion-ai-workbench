import type { GarmentDetailLock, Project } from "./db";
import { GARMENT_DETAIL_FIELD_KEYS, collectGarmentDetailReferences } from "./garment-detail-lock";
import { confirmedGarmentSource, requireConfirmedGarment } from "./confirmed-garment";

/** 兼容原有换装执行接口；仅映射人工确认事实，不混入AI识别字段或旧备注。 */
export function confirmedGarmentLock(project: Project): GarmentDetailLock {
  const spec = requireConfirmedGarment(project);
  const source = confirmedGarmentSource(project)!;
  const fields = Object.fromEntries(GARMENT_DETAIL_FIELD_KEYS.map((key) => [key, {
    value: "未填写，以产品图为准", confidence: 0, visibility: "not_visible", sourceRoles: ["manual_confirmed_spec"],
  }])) as GarmentDetailLock["fields"];
  const values = { category: spec.productType, neckline: spec.neckline, sleeve: spec.sleeve, hem: spec.hem,
    pocketShape: spec.pockets, paneling: spec.construction, fabricTexture: spec.material };
  for (const [key, value] of Object.entries(values)) if (value) fields[key as keyof typeof fields] = {
    value, confidence: 1, visibility: value === "无" || value === "无口袋" ? "not_applicable" : "visible", sourceRoles: ["manual_confirmed_spec"],
  };
  if (spec.buttonCount !== undefined) fields.buttonCount = {
    value: String(spec.buttonCount), confidence: 1, visibility: spec.buttonCount === 0 ? "not_applicable" : "visible", sourceRoles: ["manual_confirmed_profile"],
  };
  const safeDetailKeys = Array.isArray(spec.detailKeys) ? spec.detailKeys : [];
  const selectedProject = { ...project, assets: Object.fromEntries(Object.entries(project.assets).filter(([key]) => safeDetailKeys.includes(key as typeof spec.detailKeys[number]))) as Project["assets"] };
  return { version: "garment-detail-lock-v2", status: "locked", sourceImage: source, sourceSignature: spec.sourceSignature,
    productType: spec.productType, fields, protectedDetails: [], issues: [], lockedAt: spec.confirmedAt,
    primaryView: spec.primaryView || (source === project.assets.productBackImage ? "back" : "unknown"),
    detailReferences: collectGarmentDetailReferences(selectedProject, source).map(reference => ({ ...reference, note: undefined })),
  };
}
