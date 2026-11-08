import "server-only";
import sharp from "sharp";
import {required,timeout} from "../config";
import {DEFAULT_FASHN_TRYON_MODEL,buildFashnEditRequest,buildFashnRequest} from "../provider-contracts";
import type {GenerateInput,ImageProvider,ProviderResult} from "../types";
import type {ProviderRuntimeConfig} from "../provider-settings-types";

type FashnError={message?:string}|string|null;
const errorText=(error:FashnError)=>typeof error==="string"?error:error?.message||"未知错误";

function dataUrlBuffer(value:string){
  const match=value.match(/^data:([^;]+);base64,(.+)$/s);
  if(!match)throw new Error("FASHN 输入图片不是有效的 Data URL");
  return Buffer.from(match[2],"base64");
}

/** FASHN Edit 要求 mask 与底图尺寸完全一致；底图上传前可能已被缩小，这里统一对齐。 */
async function alignMaskToImage(image:string,mask:string){
  const [imageMeta,maskBuffer]=await Promise.all([sharp(dataUrlBuffer(image)).metadata(),Promise.resolve(dataUrlBuffer(mask))]);
  if(!imageMeta.width||!imageMeta.height)throw new Error("FASHN 局部重绘底图尺寸无效");
  const maskMeta=await sharp(maskBuffer).metadata();
  if(maskMeta.width===imageMeta.width&&maskMeta.height===imageMeta.height)return mask;
  const resized=await sharp(maskBuffer).resize({width:imageMeta.width,height:imageMeta.height,fit:"fill",kernel:"nearest"}).png().toBuffer();
  return `data:image/png;base64,${resized.toString("base64")}`;
}

export class FashnProvider implements ImageProvider{
  constructor(private readonly config?:ProviderRuntimeConfig){}
  async generate(input:GenerateInput,model:string):Promise<ProviderResult>{
    const key=this.config?.apiKey||required("FASHN_API_KEY","精细模式需要配置 FASHN_API_KEY");
    const base=(this.config?.baseUrl||process.env.FASHN_API_BASE_URL||"https://api.fashn.ai/v1").replace(/\/$/,"");
    // 换装、以及“把服装穿到姿势参考图上”的三姿势走试衣模型；复色、局部重绘走 FASHN Edit。
    const tryon=input.workflow==="tryon"||Boolean(input.referenceTryon);
    const tryonModel=/^tryon/i.test(model)?model:DEFAULT_FASHN_TRYON_MODEL;
    const request=tryon
      ?buildFashnRequest(input,input.workflow==="tryon"?model:tryonModel)
      :buildFashnEditRequest(input.mask?{...input,mask:await alignMaskToImage(input.images[0],input.mask)}:input);
    const usedModel=request.model_name;
    const submitted=await fetch(`${base}/run`,{
      method:"POST",
      headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json"},
      body:JSON.stringify(request),
      signal:AbortSignal.timeout(timeout()),
    });
    const job=await submitted.json().catch(()=>({})) as {id?:string;message?:string;error?:FashnError};
    if(!submitted.ok)throw new Error(`FASHN 提交失败（${submitted.status}）：${job.message||errorText(job.error||null)}`);
    if(!job.id)throw new Error("FASHN 未返回任务ID");
    const started=Date.now();
    while(Date.now()-started<timeout()){
      await new Promise(resolve=>setTimeout(resolve,2000));
      const response=await fetch(`${base}/status/${encodeURIComponent(job.id)}`,{
        headers:{Authorization:`Bearer ${key}`},
        signal:AbortSignal.timeout(timeout()),
      });
      const status=await response.json().catch(()=>({})) as {status?:string;output?:string[];error?:FashnError};
      if(!response.ok)throw new Error(`FASHN 查询失败（${response.status}）：${errorText(status.error||null)}`);
      if(["failed","canceled","time_out"].includes(status.status||""))throw new Error(`FASHN 生成失败：${errorText(status.error||null)}`);
      const url=status.output?.[0];
      if(status.status==="completed"&&url)return {provider:this.config?.name||"fashn",model:usedModel,temporaryImageUrl:url};
    }
    throw new Error("FASHN 生成超时");
  }
}
