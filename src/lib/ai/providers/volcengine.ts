import "server-only";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import https from "node:https";
import path from "node:path";
import {required,timeout} from "../config";
import {
  buildVolcengineRequest,
  parseVolcengineImage,
  volcengineImagesEndpoint,
  type VolcengineImageResponse,
} from "../provider-contracts";
import type {ProviderRuntimeConfig} from "../provider-settings-types";
import type {GenerateInput,ImageProvider,ProviderResult} from "../types";
import {
  describeVolcengineConnectionError,
  VOLCENGINE_TCP_KEEPALIVE_MS,
  volcengineRequestTimeoutMs,
} from "../volcengine-transport";
import {
  createProxyAwareTlsConnection,
  resolveHttpProxyForUrl,
} from "../network-proxy";

function apiError(data:VolcengineImageResponse){
  return typeof data.error==="string"?data.error:[data.error?.code,data.error?.message||data.message||"未知错误"].filter(Boolean).join("：");
}

function sdkBaseUrl(baseUrl:string){
  return baseUrl.trim().replace(/\/images\/generations\/?$/i,"").replace(/\/$/,"");
}

function trustedVolcengineImageHost(raw?:string){
  if(!raw)return;
  try{
    const hostname=new URL(raw).hostname.toLowerCase();
    if(hostname==="volces.com"||hostname.endsWith(".volces.com"))return hostname;
  }catch{}
}

function localSdk(){
  // 桌面正式工作流默认与“基础连接测试”使用同一套 Node HTTPS 通道。
  // Python urllib 在部分 macOS 系统代理/Clash 组合下会在多图 POST 开始后
  // 立刻收到 RemoteDisconnected，造成“连接测试成功、实际任务失败”。仅在
  // 明确设置兼容开关时才启用桥接，避免两条网络栈产生不一致结果。
  if(process.env.VOLCENGINE_USE_PYTHON_BRIDGE!=="1")return;
  const bridge=process.env.VOLCENGINE_PYTHON_BRIDGE||path.join(process.cwd(),"scripts","volcengine-seedream.py");
  if(!existsSync(bridge))return;
  const configured=process.env.VOLCENGINE_PYTHON_BIN;
  if(configured)return {python:configured,bridge};
  const virtualEnvironment=process.platform==="win32"
    ?path.join(process.cwd(),".venv","Scripts","python.exe")
    :path.join(process.cwd(),".venv","bin","python");
  if(existsSync(virtualEnvironment))return {python:virtualEnvironment,bridge};
  return {python:process.platform==="win32"?"python":"python3",bridge};
}

function sdkGenerate(
  request:ReturnType<typeof buildVolcengineRequest>,
  key:string,
  baseUrl:string,
):Promise<VolcengineImageResponse|undefined>{
  const runtime=localSdk();
  if(!runtime)return Promise.resolve(undefined);
  return new Promise((resolve,reject)=>{
    const child=spawn(runtime.python,[runtime.bridge],{
      env:{...process.env,ARK_API_KEY:key,ARK_BASE_URL:sdkBaseUrl(baseUrl)},
      stdio:["pipe","pipe","pipe"],
      windowsHide:true,
    });
    const chunks:Buffer[]=[],errors:Buffer[]=[];
    let settled=false;
    const finish=(callback:()=>void)=>{if(settled)return;settled=true;clearTimeout(timer);callback()};
    const timer=setTimeout(()=>{
      child.kill();
      finish(()=>reject(new Error("Seedream Python SDK 请求超时，请重试")));
    },timeout());
    child.stdout.on("data",chunk=>chunks.push(Buffer.from(chunk)));
    child.stderr.on("data",chunk=>errors.push(Buffer.from(chunk)));
    child.stdin.on("error",()=>{});
    child.on("error",error=>finish(()=>{
      if((error as NodeJS.ErrnoException).code==="ENOENT")resolve(undefined);
      else reject(new Error(`无法启动 Seedream Python SDK：${error.message}`));
    }));
    child.on("close",code=>finish(()=>{
      const output=Buffer.concat(chunks).toString("utf8").trim();
      const errorOutput=Buffer.concat(errors).toString("utf8").trim();
      if(code!==0){
        let message=errorOutput;
        try{
          const parsed=JSON.parse(errorOutput) as {error?:string};
          if(parsed.error)message=parsed.error;
        }catch{}
        reject(new Error(message||`Seedream Python 桥接异常退出（${code??"未知"}）`));
        return;
      }
      try{resolve(JSON.parse(output) as VolcengineImageResponse)}
      catch{reject(new Error("Seedream Python SDK 返回了无法解析的结果"))}
    }));
    child.stdin.end(JSON.stringify(request));
  });
}

function restGenerate(
  request:ReturnType<typeof buildVolcengineRequest>,
  key:string,
  baseUrl:string,
):Promise<VolcengineImageResponse>{
  const endpoint=new URL(volcengineImagesEndpoint(baseUrl));
  if(endpoint.protocol!=="https:")throw new Error("火山方舟 Base URL 必须使用 HTTPS");
  const body=JSON.stringify(request),requestTimeoutMs=volcengineRequestTimeoutMs(timeout());
  return new Promise((resolve,reject)=>{
    let settled=false,totalBytes=0,statusCode=0;
    const chunks:Buffer[]=[];
    let deadline:NodeJS.Timeout|null=null;
    const finish=(callback:()=>void)=>{
      if(settled)return;
      settled=true;
      if(deadline)clearTimeout(deadline);
      callback();
    };
    // 强制使用 HTTPS/1.1。Seedream 的图片生成通常在一两分钟内没有响应体，
    // macOS 代理会取消这种空闲的 HTTP/2 stream/ping；独立 HTTP/1.1 连接配合
    // 系统代理隧道与 TCP keepalive 能避开该问题，同时仍然只提交一次请求，断线后不会重放。
    const proxyUrl=resolveHttpProxyForUrl(endpoint.toString());
    const requestHandle=https.request({
      protocol:"https:",
      hostname:endpoint.hostname,
      port:endpoint.port||443,
      method:"POST",
      path:`${endpoint.pathname}${endpoint.search}`,
      agent:false,
      ...(proxyUrl?{createConnection:createProxyAwareTlsConnection(proxyUrl,20_000)}:{}),
      headers:{
        authorization:`Bearer ${key}`,
        "content-type":"application/json",
        accept:"application/json",
        "content-length":String(Buffer.byteLength(body)),
        connection:"close",
      },
    },response=>{
      statusCode=response.statusCode||0;
      response.on("data",chunk=>{
        totalBytes+=chunk.length;
        if(totalBytes>64*1024*1024){
          requestHandle.destroy(new Error("火山方舟响应超过 64MB 安全上限"));
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      response.on("aborted",()=>finish(()=>reject(new Error(describeVolcengineConnectionError(Object.assign(new Error("火山方舟在返回完整图片前关闭了响应"),{code:"ECONNRESET"}),requestTimeoutMs)))));
      response.on("error",error=>finish(()=>reject(new Error(describeVolcengineConnectionError(error,requestTimeoutMs)))));
      response.on("end",()=>finish(()=>{
        const raw=Buffer.concat(chunks).toString("utf8");
        let data:VolcengineImageResponse={};
        try{data=raw?JSON.parse(raw) as VolcengineImageResponse:{}}
        catch{reject(new Error(`Seedream 返回了无法解析的响应（HTTP ${statusCode}）`));return}
        if(statusCode<200||statusCode>=300){
          reject(new Error(`Seedream 调用失败（HTTP ${statusCode}）：${apiError(data)}`));
          return;
        }
        resolve(data);
      }));
    });
    requestHandle.on("socket",socket=>{
      socket.setNoDelay(true);
      socket.setKeepAlive(true,VOLCENGINE_TCP_KEEPALIVE_MS);
      socket.setTimeout(requestTimeoutMs);
    });
    requestHandle.on("error",error=>finish(()=>reject(new Error(describeVolcengineConnectionError(error,requestTimeoutMs)))));
    deadline=setTimeout(()=>{
      const timeoutError=Object.assign(new Error("Seedream 图像生成等待超时"),{code:"ETIMEDOUT"});
      requestHandle.destroy(timeoutError);
    },requestTimeoutMs);
    requestHandle.end(body);
  });
}

export class VolcengineProvider implements ImageProvider{
  constructor(private readonly config?:ProviderRuntimeConfig){}

  async generate(input:GenerateInput,model:string):Promise<ProviderResult>{
    const key=this.config?.apiKey||process.env.ARK_API_KEY||process.env.VOLCENGINE_API_KEY||required("ARK_API_KEY","火山方舟 API Key 未配置");
    const base=this.config?.baseUrl||process.env.VOLCENGINE_API_BASE_URL||"https://ark.cn-beijing.volces.com/api/v3";
    const request=buildVolcengineRequest(input,model);
    const data=await sdkGenerate(request,key,base)||await restGenerate(request,key,base);
    const parsed=parseVolcengineImage(data);
    return {
      provider:this.config?.name||"volcengine",
      model,
      ...parsed,
      trustedImageHost:trustedVolcengineImageHost(parsed.temporaryImageUrl),
    };
  }
}
