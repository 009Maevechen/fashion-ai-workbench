/**
 * FASHN Edit 的一句话指令。FASHN 是专用服装模型，prompt 只用于简短的编辑说明，
 * 工作台给通用图像模型写的数千字中文结构化规则不能原样发给它。
 * 人物、服装细节和背景的保留由 FASHN 自身负责，生成后仍走工作台原有的质检。
 */

export function fashnPoseInstruction(options: { face: boolean; background: boolean; sceneSource?: "reference" | "base" }) {
  return [
    "Change only the model's pose to exactly match the pose, body angle, framing and camera viewpoint of the reference image.",
    "Crop the image at the same body parts as the reference image; if the reference does not show the head or feet, do not show them either, and do not zoom out to a full-body shot.",
    "Keep the same person, face, hair, skin tone and body shape from the base image.",
    "Keep the garment exactly the same: same color, fabric, fit, length, pockets, seams, buttons and every design detail.",
    options.sceneSource === "reference" ? "Match the pose reference's background, room layout, lighting and framing." : options.background ? "Keep the background and lighting from the base image." : "Keep a clean, similar background and lighting.",
    options.face ? "The face may be visible and must stay the same person." : "Do not show the face; keep it out of frame or turned away.",
    options.sceneSource === "reference" ? "Never copy the person or clothing from the reference image." : "Never copy the person, clothing or background from the reference image.",
  ].join(" ");
}

const GARMENT_WORDS: Record<string, string> = {
  上衣: "top",
  裤装: "pants",
  连衣裙: "dress",
  半身裙: "skirt",
  套装: "outfit",
};

/** 三姿势“参考图直接换装”：只换当前商品这一件，姿势、景别、裁切和其余穿搭全部照姿势参考图。 */
export function fashnReferenceTryonInstruction(productType: string) {
  const garment = GARMENT_WORDS[productType] || "garment";
  return `Replace only the ${garment} with the product garment and copy every product detail exactly (pockets, pocket flaps, buttons, seams, stitching, fabric, color, and any metallic, foil or coated surface finish with its exact coverage and shine). Keep the person, pose, framing, crop, background and all other clothing and accessories exactly as in the model image.`;
}

export function fashnRecolorInstruction(options: { colorName: string; hex?: string; garmentArea?: string }) {
  const hex = options.hex && /^#[0-9a-f]{6}$/i.test(options.hex.trim()) ? options.hex.trim().toUpperCase() : "";
  const target = hex ? `${hex} (${options.colorName})` : options.colorName;
  const area = options.garmentArea?.trim() ? `the garment (${options.garmentArea.trim()})` : "the garment";
  return [
    `Recolor only ${area} to the target color ${target}; use the reference image only as the color reference.`,
    "Keep the garment design, fabric texture, knit or weave pattern, stitching, folds, shading and every detail unchanged.",
    "Keep the person, face, pose, hair, skin, other clothing, background and lighting exactly the same.",
  ].join(" ");
}

export function fashnInpaintInstruction(correction: string) {
  return `Edit only inside the masked area: ${correction.trim()} Keep everything outside the mask exactly unchanged, including the person, garment details and background.`;
}
