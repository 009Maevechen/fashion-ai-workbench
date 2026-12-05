import type { GarmentDetailLock, Project } from "./db";
import { CONFIRMED_DETAIL_KEYS, confirmGarmentForProject, confirmedGarmentSourceSignature } from "./confirmed-garment";
import { stripButtonCountText } from "./garment-button-count";

/** A new product photo starts a new set of garment facts, with the same project and model. */
export function resetProductPhotoEvidence(project: Project, preserveCrop = false) {
  const assets = { ...project.assets };
  const assetEvidence = { ...project.assetEvidence };
  const assetImageVersions = { ...project.assetImageVersions };
  for (const key of CONFIRMED_DETAIL_KEYS) {
    delete assets[key];
    delete assetEvidence[key];
    delete assetImageVersions[key];
  }
  delete assetEvidence.garmentImage;
  if (!preserveCrop) {
    delete assets.garmentCropImage;
    delete assets.garmentCropRegion;
    delete assetImageVersions.garmentCropImage;
  }
  const profile = project.profile && {
    ...project.profile, attributes: undefined, manualAttributeKeys: undefined,
    detailDescription: undefined, protectionItems: undefined, manualProtectionEdited: undefined,
    reviewStatus: "draft" as const,
  };
  const settings = { ...project.settings };
  if (settings.tryon) settings.tryon = {
    ...settings.tryon, selectedCandidateImage: undefined, activeCandidateSlot: undefined,
    garmentDescription: "", detailRequirements: "", extraRequirements: undefined,
    protectedItems: [], revisionRequest: undefined, revisionMessages: undefined,
  };
  return { assets, assetEvidence, assetImageVersions, profile, settings,
    confirmedGarmentSpec: undefined, confirmedGarmentAiDraft: undefined, garmentProfile: undefined, productVisualAnalysis: undefined,
    garmentDetailLock: undefined, confirmedTryonImage: undefined,
    status: "新产品图待识别", stepStatuses: { ...project.stepStatuses, "2": "ready" as const },
  };
}

const uncertainDetail = /无法|未知|不确定|疑似|可能|看不清/;

export function garmentDetailsFromAnalysis(lock: GarmentDetailLock) {
  const read = (key: keyof GarmentDetailLock["fields"]) => {
    const field = lock.fields[key];
    if (!field || field.confidence < 0.75 || field.visibility !== "visible" ||
        uncertainDetail.test(field.value)) return "";
    return field.value.trim();
  };
  const join = (limit: number, ...values: string[]) => {
    let result = "";
    for (const value of new Set(values.map(value => stripButtonCountText(value)).filter(Boolean))) {
      const next = result ? `${result}；${value}` : value;
      if (next.length <= limit) result = next;
    }
    return result;
  };
  const fresh = lock.freshProduct;
  const countField = lock.fields.buttonCount;
  const count = read("buttonCount") || (countField?.visibility === "not_applicable" && countField.confidence >= 0.85 && /^(?:无|无纽扣|无钮扣|无扣子|0)$/.test(countField.value.trim()) ? "0" : "");
  const hasFullView = countField?.sourceRoles.some(role => ["garment_primary", "front", "back"].includes(role));
  const buttonCount = fresh?.buttonCountFullyVisible && hasFullView && /^\d{1,3}$/.test(count) ? Number(count) : undefined;
  const field = (...keys: Array<keyof GarmentDetailLock["fields"]>) => join(180, ...keys.map(read));
  return {
    productType: fresh?.productType ?? undefined,
    mainColor: fresh?.mainColor && !uncertainDetail.test(fresh.mainColor) ? fresh.mainColor : "",
    buttonCount,
    neckline: field("neckline"), sleeve: field("sleeve"), hem: field("hem", "trouserShape", "slit"),
    pockets: field("pocketShape", "pocketPosition", "pocketCount") ||
      (lock.fields.pocketCount?.visibility === "not_applicable" && lock.fields.pocketCount.confidence >= 0.85 ? "无口袋" : ""),
    construction: field("subcategory", "placket", "paneling", "fit", "silhouette", "waistband", "length"),
    material: field("fabricTexture", "fabricGloss", "drape"),
    notes: join(600,
      ...(["buttonColor", "buttonShape", "buttonPosition"] as const).map(key => {
        const value = read(key);
        return value ? `纽扣${{ buttonColor: "颜色", buttonShape: "形状", buttonPosition: "位置" }[key]}：${value}` : "";
      }),
      ...(["stripes", "trim", "edgeDetail", "stitching", "print", "embroidery", "drawstring", "symmetry", "otherDetails"] as const).map(read)),
  };
}

export function specFromNewProductPhoto(project: Project, lock: GarmentDetailLock) {
  if (lock.hasMultipleGarments) throw new Error("产品图里有多套或多色服装，请先框选本次要换装的一整套，再开始。");
  if (!lock.freshProduct) throw new Error("识别模型没有返回新图的颜色和款式，请重试识别或手动填写服装资料。");
  const details = garmentDetailsFromAnalysis(lock);
  if (!details.productType || !details.mainColor || lock.freshProduct?.usable !== true) {
    throw new Error("新图未能确认完整款式或服装颜色。请换一张清晰的单款图，或框选完整服装后重试。");
  }
  return { ...confirmGarmentForProject(project, {
    spec: details, revision: project.confirmedGarmentSpec?.revision || 0, sourceSignature: confirmedGarmentSourceSignature(project, []),
  }), origin: "new_photo" as const, primaryView: lock.primaryView };
}
