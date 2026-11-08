export type WorkflowType = "tryon" | "pose" | "recolor" | "inpaint";
/** 需要独立模型槽位的生成工作流（局部重绘 inpaint 复用图片编辑模型，无独立槽位）。 */
export type GenerationWorkflow = "tryon" | "pose" | "recolor";
export type GenerationMode = "fast" | "standard" | "quality";
export type GenerationStatus = "idle"|"uploading"|"queued"|"generating"|"success"|"failed"|"awaiting_confirmation"|"confirmed"|"needs_review"|"needs_redo"|"stale"|"interrupted";
export type GenerationResult = { id:string; workflow:WorkflowType; provider:string; model:string; status:GenerationStatus; inputImages:string[]; outputImages:string[]; createdAt:string; finishedAt?:string; error?:string };
/** editInstruction：给只接受简短英文指令的专用服装模型（FASHN）用的一句话说明；通用模型仍读完整 prompt。
 * referenceTryon：三姿势用试衣模型把服装穿到姿势参考图上（images[0]=姿势参考图，images[1]=服装图）。 */
export type GenerateInput = { workflow:WorkflowType; provider?:string; model?:string; images:string[]; prompt:string; editInstruction?:string; referenceTryon?:boolean; mask?:string; options:{ mode:GenerationMode; sku:string; candidate?:number; color?:string; seed?:number; size?:{width:number;height:number} } };
export type ProviderResult = { provider:string; model:string; temporaryImageUrl?:string; imageBase64?:string; mimeType?:string; trustedImageHost?:string };
export interface ImageProvider { generate(input:GenerateInput, model:string):Promise<ProviderResult> }
