import type {GenerateInput} from "./types";

export const DEFAULT_SEEDREAM_MODEL="doubao-seedream-5-0-pro-260628";
export const MIMO_API_ORIGIN = "https://api.xiaomimimo.com";

export function mimoPayAsYouGoKeyError(baseUrl: string, key?: string) {
  if (key && /^(?:tp|ttp)-/.test(key.trim()) && URL.canParse(baseUrl) && new URL(baseUrl).origin === MIMO_API_ORIGIN) {
    return "小米 MiMo 认证失败：按量付费接口需要小米开放平台签发的 sk- 密钥，当前填的是 Token Plan 套餐密钥。请替换密钥并保存后再测试。";
  }
}

export function providerInputImageFilename(workflow:GenerateInput["workflow"],index:number,extension:string,totalImages=2){
  if(workflow==="tryon")return index===0?`01-model-reference-keep-person-pose-scene.${extension}`:index===1?`02-garment-product-use-clothing-only.${extension}`:`${String(index+1).padStart(2,"0")}-garment-detail-reference.${extension}`;
  if(workflow==="pose"){
    if(index===0)return `01-source-model-keep-exact-person-and-scene.${extension}`;
    if(index===totalImages-1)return `${String(index+1).padStart(2,"0")}-pose-reference-use-pose-only-discard-person.${extension}`;
    return index===1
      ? `02-garment-product-use-clothing-only.${extension}`
      : `${String(index+1).padStart(2,"0")}-garment-evidence-structure-and-details-only.${extension}`;
  }
  return index===0?`01-source-image-recolor-garment-only.${extension}`:`02-color-reference-use-color-only.${extension}`;
}

export type VolcengineImageResponse={
  data?:Array<{url?:string;b64_json?:string}>;
  error?:{code?:string;message?:string}|string;
  message?:string;
};

export function volcengineImagesEndpoint(baseUrl:string){
  const base=baseUrl.trim().replace(/\/$/,"");
  return /\/images\/generations$/i.test(base)?base:`${base}/images/generations`;
}

export function buildVolcengineRequest(input:GenerateInput,model:string){
  const image=input.images.length===1?input.images[0]:input.images;
  // Seedream 5.0 Pro / Flash only generate a single image and reject the
  // sequential_image_generation field. Lite / 4.5 / 4.0 still require the
  // field when explicitly disabling their group-image mode.
  const supportsSequentialImageGeneration=!/seedream[-_.]?5[-_.]?0[-_.]?(?:pro|flash)/i.test(model);
  return {
    model,
    prompt:input.prompt,
    ...(input.images.length?{image}:{}),
    ...(supportsSequentialImageGeneration?{sequential_image_generation:"disabled"}:{}),
    stream:false,
    // 只让生成接口返回短小的临时 URL，再由工作台立即下载并持久化。
    // 2K 图片改用 b64_json 会把数 MB 图片正文塞进已经等待一两分钟的同一
    // 响应，macOS 代理或服务端很容易在正文未传完时 ECONNRESET。URL 是
    // 方舟官方默认返回方式，下载重试不会再次调用模型，也不会重复计费。
    response_format:"url",
    size:input.workflow==="recolor"&&input.options.mode==="fast"?"1K":"2K",
    // 火山默认会在右下角添加“AI生成”明水印；工作台需要可直接交付的
    // 原始画面，因此在请求源头关闭明水印（不对成品做裁切或涂抹）。
    watermark:false,
    ...(input.options.seed===undefined?{}:{seed:input.options.seed}),
  };
}

export function parseVolcengineImage(data:VolcengineImageResponse){
  const item=data.data?.[0];
  let imageBase64=item?.b64_json,mimeType="image/jpeg";
  if(imageBase64?.startsWith("data:")){
    const parts=imageBase64.match(/^data:([^;,]+);base64,(.+)$/);
    if(parts){mimeType=parts[1];imageBase64=parts[2]}
  }
  if(!item?.url&&!imageBase64)throw new Error("Seedream 响应中没有可读取的图片");
  return {temporaryImageUrl:item?.url,imageBase64,mimeType};
}

export type OpenAiCompatibleResponse={data?:Array<{url?:string;b64_json?:string;image_url?:string}>;output?:Array<{url?:string;b64_json?:string;image_url?:string}|string>;images?:Array<{url?:string;b64_json?:string}|string>;result?:{url?:string;b64_json?:string}|string;url?:string;image?:string;error?:{message?:string}|string;message?:string};

export function buildOpenAiCompatibleRequest(input:GenerateInput,model:string){return {model,prompt:input.prompt,image:input.images.length===1?input.images[0]:input.images,images:input.images,n:1,response_format:"b64_json",size:input.options.size?`${input.options.size.width}x${input.options.size.height}`:"1024x1536",...(input.options.seed===undefined?{}:{seed:input.options.seed})}}
export function parseOpenAiCompatibleImage(data:OpenAiCompatibleResponse){const item=data.data?.[0]||data.output?.[0]||data.images?.[0]||data.result,object=(typeof item==="object"&&item?item:undefined) as {url?:string;b64_json?:string;image_url?:string}|undefined,temporaryImageUrl=typeof item==="string"&&(item.startsWith("https://")||item.startsWith("http://"))?item:object?.url||object?.image_url||data.url;let imageBase64=object?.b64_json||data.image||(typeof item==="string"&&!temporaryImageUrl?item:undefined),mimeType="image/jpeg";if(imageBase64?.startsWith("data:")){const parts=imageBase64.match(/^data:([^;,]+);base64,(.+)$/);if(parts){mimeType=parts[1];imageBase64=parts[2]}}if(!temporaryImageUrl&&!imageBase64)throw new Error("中转站响应中没有可读取的图片，请确认模型支持图片生成或编辑");return {temporaryImageUrl,imageBase64,mimeType}}

export function buildBflRequest(input:GenerateInput){
  return {
    person:input.images[0],
    garment:input.images[1],
    prompt:input.prompt,
    output_format:"jpeg",
  };
}

/** FASHN 默认换装模型：Try-On Max（标准档每张 3 积分）。v1.6 每张 1 积分但出图分辨率低，放大后会发软。 */
export const DEFAULT_FASHN_TRYON_MODEL="tryon-max";

/**
 * FASHN 官方定价（每张输出图）。v1.6 各档都是 1 积分；tryon-max 与 edit 按档位与分辨率计价，
 * 与 buildFashnRequest / buildFashnEditRequest 的映射一致：快速=fast·1k，标准=balanced·2k，精细=quality·2k。
 */
export function fashnCreditsPerImage(model:string,mode:"fast"|"standard"|"quality"){
  if(/tryon[-_.]?v?1[-_.]?6/i.test(model))return 1;
  return mode==="fast"?1:mode==="quality"?4:3;
}

/** FASHN GET /v1/credits 返回 {credits:{total,subscription,on_demand}}，用于连接测试时显示剩余积分。 */
export function fashnCreditsMessage(data:unknown){
  const credits=(data as {credits?:{total?:unknown;subscription?:unknown;on_demand?:unknown}}|null)?.credits;
  if(credits?.total===undefined||credits.total===null)return "";
  const total=Number(credits.total);
  if(!Number.isFinite(total))return "";
  const subscription=Number(credits.subscription),onDemand=Number(credits.on_demand);
  const parts=[Number.isFinite(subscription)?`套餐 ${subscription}`:"",Number.isFinite(onDemand)?`充值 ${onDemand}`:""].filter(Boolean);
  return `，剩余 ${total} 积分${parts.length?`（${parts.join("，")}）`:""}`;
}

/**
 * FASHN Edit（model_name=edit）：以第一张为底图，按简短指令编辑。
 * 三姿势用最后一张姿势参考图、复色用第二张颜色参考图作为 image_context；局部重绘带 mask。
 */
export function buildFashnEditRequest(input:GenerateInput){
  const instruction=input.editInstruction?.trim();
  if(!instruction)throw new Error("FASHN Edit 需要简短的编辑指令，当前工作流没有提供");
  const context=input.workflow==="pose"?input.images[input.images.length-1]:input.workflow==="recolor"?input.images[1]:undefined;
  const generationMode=input.options.mode==="fast"?"fast":input.options.mode==="quality"?"quality":"balanced";
  return {
    model_name:"edit",
    inputs:{
      image:input.images[0],
      prompt:instruction,
      ...(context&&context!==input.images[0]?{image_context:context}:{}),
      ...(input.mask?{mask:input.mask}:{}),
      generation_mode:generationMode,
      resolution:input.options.mode==="fast"?"1k":"2k",
      num_images:1,
      output_format:"jpeg",
      return_base64:false,
      ...(input.options.seed===undefined?{}:{seed:input.options.seed}),
    },
  };
}

export function buildFashnRequest(input:GenerateInput,model:string){
  if(/tryon[-_.]?v?1[-_.]?6/i.test(model)){
    const mode=input.options.mode==="fast"?"performance":input.options.mode==="quality"?"quality":"balanced";
    return {
      model_name:model,
      inputs:{
        model_image:input.images[0],
        garment_image:input.images[1],
        category:"auto",
        segmentation_free:true,
        // FASHN 官方的 permissive 档位允许正常泳装、内衣与露肤服饰，
        // 同时继续拦截明确不合规内容；不使用关闭审核的 none 档位。
        moderation_level:"permissive",
        garment_photo_type:"auto",
        mode,
        num_samples:1,
        output_format:"jpeg",
        return_base64:false,
        ...(input.options.seed===undefined?{}:{seed:input.options.seed}),
      },
    };
  }
  const generationMode=input.options.mode==="fast"?"fast":input.options.mode==="quality"?"quality":"balanced";
  return {
    model_name:model,
    inputs:{
      model_image:input.images[0],
      product_image:input.images[1],
      // FASHN 的 prompt 只用于“塞进裤子、卷起袖子”这类简短穿法调整；留空时由
      // 专用试衣模型按两张图自动处理。工作台给通用图像模型写的数千字结构化
      // 指令不能原样发给它，只发调用方给的一句话 editInstruction。
      prompt:input.editInstruction?.trim()||"",
      generation_mode:generationMode,
      resolution:input.options.mode==="fast"?"1k":"2k",
      num_images:1,
      output_format:"jpeg",
      return_base64:false,
      ...(input.options.seed===undefined?{}:{seed:input.options.seed}),
    },
  };
}
