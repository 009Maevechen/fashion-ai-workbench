import "server-only";
import type {GenerateInput,ImageProvider,ProviderResult} from "../../types";
import type {ProviderRuntimeConfig} from "../../provider-settings-types";
import {sycEndpoint} from "./config";
import {readSycResponse,sycNetworkError,sycResponseTrace} from "./errors";
import {parseSycImageResponse} from "./response-parser";
import {serializeSycRequest} from "./request-queue";
import {normalizeSycImageUrl} from "./image-url";
import {providerInputImageFilename} from "../../provider-contracts";
import {sycImageRequestFields} from "./request-options";
import {sycImageTransportOptions} from "./request-options";
import {readSycImageStream} from "./image-stream";
import {assertProviderImageMask} from "../../image-mask";

function dataUrl(value:string){
  const match=value.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s);
  if(!match)throw new Error("SYC 输入图片不是有效的图片 Data URL");
  return {mime:match[1],bytes:Buffer.from(match[2],"base64")};
}

export class SycImageProvider implements ImageProvider{
  constructor(private readonly config:ProviderRuntimeConfig){}
  async generate(input:GenerateInput,model:string):Promise<ProviderResult>{
    assertProviderImageMask({type:this.config.type,model},input.mask);
    const configured=this.config.syc||{stream:false,partialImages:1,returnBase64:true,codexCliCompatible:false,timeoutSeconds:600};
    const options=sycImageTransportOptions(configured,input.images.length);
    const headers:HeadersInit={Authorization:`Bearer ${this.config.apiKey}`,Accept:options.stream?"text/event-stream":"application/json"};
    const optionalFields=sycImageRequestFields(options);
    // 尺寸由调用方按基准图比例 + 档位计算后传入；未传入时才回退默认竖版。
    const requestSize=input.options.size?`${input.options.size.width}x${input.options.size.height}`:"1024x1536";
    let body:BodyInit,url:string,uploadBytes=0;
    if(input.images.length){
      url=sycEndpoint(this.config.baseUrl,"edits");
      const form=new FormData();
      form.set("model",model);form.set("prompt",input.prompt);form.set("n","1");form.set("size",requestSize);
      for(const [key,value] of Object.entries(optionalFields))form.set(key,String(value));
      input.images.forEach((image,index)=>{const part=dataUrl(image),ext=part.mime==="image/png"?"png":part.mime==="image/webp"?"webp":"jpg";uploadBytes+=part.bytes.length;form.append("image[]",new Blob([part.bytes],{type:part.mime}),providerInputImageFilename(input.workflow,index,ext,input.images.length))});
      if(input.mask){const mask=dataUrl(input.mask);form.append("mask",new Blob([mask.bytes],{type:"image/png"}),`mask.png`)}
      body=form;
    }else{
      url=sycEndpoint(this.config.baseUrl,"generations");headers["Content-Type"]="application/json";
      body=JSON.stringify({model,prompt:input.prompt,n:1,size:requestSize,...optionalFields});
    }
    // 每张图都用新连接：被网关中断过的连接若被下一张复用，会在上传完成前就收到 499。
    headers["Connection"]="close";
    const payload=await serializeSycRequest(async()=>{
      const requestStartedAt=Date.now();
      let response:Response;
      try{response=await fetch(url,{method:"POST",headers,body,signal:AbortSignal.timeout(options.timeoutSeconds*1000)})}catch(error){throw sycNetworkError(error)}
      const headersSeconds=((Date.now()-requestStartedAt)/1000).toFixed(1);
      const contentType=response.headers.get("content-type")||"";
      try{
        return contentType.includes("text/event-stream")
          ?(await readSycImageStream(response)).payload
          :await readSycResponse(response);
      }catch(error){
        const message=error instanceof Error?error.message:"SYC 图片请求失败";
        const elapsedSeconds=((Date.now()-requestStartedAt)/1000).toFixed(1);
        const transport=`${options.stream?"流式":"非流式"}，${headersSeconds} 秒收到响应头，共等待 ${elapsedSeconds} 秒，${sycResponseTrace(response)}`;
        const diagnostic=input.images.length
          ?`图片编辑，输入 ${input.images.length} 张 / ${(uploadBytes/1024/1024).toFixed(2)} MB，蒙版 ${input.mask?1:0} 张，${transport}`
          :`图片生成，${transport}`;
        if(input.images.length&&error instanceof Error&&/not support|unsupported|image edit|multipart|不支持/i.test(error.message))throw new Error(`SYC 当前图片模型不支持当前工作流的多图编辑：${error.message}`);
        throw new Error(`${message}；请求诊断：${diagnostic}`);
      }
    });
    const result=parseSycImageResponse(payload);
    if(result.temporaryImageUrl)result.temporaryImageUrl=normalizeSycImageUrl(result.temporaryImageUrl,this.config.baseUrl);
    return {provider:"SYC 中转站",model,...result};
  }
}
