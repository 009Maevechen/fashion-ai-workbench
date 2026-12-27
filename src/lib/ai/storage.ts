import "server-only";
import {execFile} from "node:child_process";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import {lookup} from "node:dns/promises";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import {timeout} from "./config";
import {isPrivateAddress,isProxySyntheticAddress,validateRemoteImageUrl} from "./remote-url";
import {safeSegment} from "./validators";
import {isSafeStoredPath,outputSegments} from "./storage-paths";
import {runtimeOutputSearchDirs,runtimeOutputsDir} from "../runtime-paths";
import {durableWriteFile} from "../durable-json";
import {createThumbnail} from "../image-limits";
import {readIndexedImage} from "../image-index";
import {findRecoverableOutput} from "../output-trash-recovery";
import {retryableImageDownloadError,unwrapDownloadError} from "./image-download-retry";
import {createProxyAwareTlsConnection,resolveHttpProxyForUrl} from "./network-proxy";

let root=runtimeOutputsDir();
export function updateOutputRoot(next:string){root=path.resolve(next)}
export function outputPath(sku:string,folder:string,file:string){const target=path.resolve(root,...outputSegments(sku,folder,file));if(!target.startsWith(root+path.sep))throw new Error("非法输出路径");return target}
export async function saveOutput(sku:string,folder:string,file:string,data:Buffer){
  const segments=outputSegments(sku,folder,file),parsed=path.parse(segments.at(-1)||"image.jpg");
  // 即使旧文件已被清空，也不能复用它的 URL，否则浏览器会继续展示旧图。
  const suffix=`_v${Date.now()}-${crypto.randomUUID()}${parsed.ext||".jpg"}`;
  segments[segments.length-1]=`${parsed.name.slice(0,Math.max(1,80-suffix.length))}${suffix}`;
  const target=path.resolve(root,...segments);
  if(!target.startsWith(root+path.sep))throw new Error("非法输出路径");
  await fs.mkdir(path.dirname(target),{recursive:true});
  await durableWriteFile(target,data);
  return `/api/files/${segments.map(encodeURIComponent).join("/")}`;
}
export async function saveProductAnalysisTemporary(projectId:string,file:string,data:Buffer){const segments=[".cache","product-analysis",safeSegment(projectId),safeSegment(file)],p=path.resolve(root,...segments);if(!p.startsWith(root+path.sep))throw new Error("非法临时文件路径");await fs.mkdir(path.dirname(p),{recursive:true});await durableWriteFile(p,data);return `/api/files/${segments.map(encodeURIComponent).join("/")}`}
export async function clearProductAnalysisTemporary(projectId:string){const target=path.resolve(root,".cache","product-analysis",safeSegment(projectId));if(!target.startsWith(root+path.sep))throw new Error("非法临时文件路径");await fs.rm(target,{recursive:true,force:true})}
export async function readOutput(parts:string[]){
  if(!isSafeStoredPath(parts))throw new Error("非法文件路径");
  const searchDirs=runtimeOutputSearchDirs();
  for(const directory of searchDirs){
    const p=path.resolve(directory,...parts);
    if(!p.startsWith(directory+path.sep))throw new Error("非法文件路径");
    try{
      const data=await fs.readFile(p);
      if(path.resolve(directory)!==path.resolve(root)){
        const migrated=path.resolve(root,...parts);
        if(migrated.startsWith(root+path.sep))await durableWriteFile(migrated,data).catch(()=>{});
      }
      return data;
    }catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
  }
  const recoverable=await findRecoverableOutput(searchDirs,parts);
  if(recoverable){
    const data=await fs.readFile(recoverable),restored=path.resolve(root,...parts);
    if(restored.startsWith(root+path.sep))await durableWriteFile(restored,data).catch(()=>{});
    return data;
  }
  throw new Error("图片文件不存在或保存位置已失效");
}
export async function storedOutputExists(url:string){
  const prefix="/api/files/";
  if(!url.startsWith(prefix))return true;
  let parts:string[];
  try{parts=url.slice(prefix.length).split("/").map(decodeURIComponent)}catch{return false}
  if(!isSafeStoredPath(parts))return false;
  for(const directory of runtimeOutputSearchDirs()){
    const file=path.resolve(directory,...parts);
    if(!file.startsWith(directory+path.sep))continue;
    try{await fs.access(file);return true}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
  }
  return Boolean(await findRecoverableOutput(runtimeOutputSearchDirs(),parts));
}
export async function readImageDerivative(parts:string[],kind:"preview"|"thumbnail",width:number){
  // 先读取正式原图，再按内容生成缓存键。旧缓存不得掩盖原图更新或丢失。
  const source=await readOutput(parts);
  const safeWidth=Math.round(width),hash=crypto.createHash("sha256").update(source).digest("hex");
  const target=path.resolve(root,".cache","derivatives",`${hash}-${kind}-${safeWidth}.jpg`);
  if(!target.startsWith(root+path.sep))throw new Error("非法图片缓存路径");
  try{return await fs.readFile(target)}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
  const generated=await createThumbnail(source,safeWidth,kind==="preview"?86:76);
  await fs.mkdir(path.dirname(target),{recursive:true});
  await durableWriteFile(target,generated).catch(()=>{});
  return generated;
}
const MAX_DOWNLOAD_BYTES=30*1024*1024;
async function assertPublicRemoteUrl(raw:string,trustedHostname?:string){
  const url=validateRemoteImageUrl(raw),hostname=url.hostname.replace(/^\[|\]$/g,"");
  const trusted=Boolean(trustedHostname&&hostname.toLowerCase()===trustedHostname.trim().toLowerCase());
  if(!trusted&&!/^\d+\.\d+\.\d+\.\d+$/.test(hostname)&&!hostname.includes(":")){
    const addresses=await lookup(hostname,{all:true,verbatim:true}).catch(()=>{throw new Error("无法解析模型图片地址")});
    const unsafe=addresses.some(item=>isPrivateAddress(item.address)&&!isProxySyntheticAddress(item.address));
    if(!addresses.length||unsafe)throw new Error("模型图片地址解析到了本机或内网");
  }
  return url;
}
async function readLimited(response:Response){
  const declared=Number(response.headers.get("content-length")||0);
  if(declared>MAX_DOWNLOAD_BYTES)throw new Error("模型返回图片超过 30MB 限制");
  if(!response.body)throw new Error("模型返回图片没有可读取的内容");
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;if(!value)continue;
      total+=value.byteLength;if(total>MAX_DOWNLOAD_BYTES)throw new Error("模型返回图片超过 30MB 限制");chunks.push(value);
    }
  }catch(error){await reader.cancel().catch(()=>{});throw error}
  return Buffer.concat(chunks.map(chunk=>Buffer.from(chunk)),total);
}
const DOWNLOAD_ATTEMPT_TIMEOUT_MS = 45_000;

function httpsDownloadBuffer(url:URL,timeoutMs:number,signal?:AbortSignal,proxyUrl?:string){
  return new Promise<{status:number;location?:string;mime:string;buffer:Buffer}>((resolve,reject)=>{
    let settled=false;
    let total=0;
    const chunks:Buffer[]=[];
    const req=https.request({
      protocol:url.protocol,
      hostname:url.hostname,
      port:url.port||443,
      method:"GET",
      path:`${url.pathname}${url.search}`,
      agent:false,
      ...(proxyUrl?{createConnection:createProxyAwareTlsConnection(proxyUrl,Math.min(timeoutMs,25_000))}:{}),
      headers:{Accept:"image/jpeg,image/png,image/webp",Connection:"close"},
    },response=>{
      const status=response.statusCode||0;
      const location=typeof response.headers.location==="string"?response.headers.location:undefined;
      const mime=typeof response.headers["content-type"]==="string"?response.headers["content-type"]:"";
      if([301,302,303,307,308].includes(status)){
        response.resume();
        finish(()=>resolve({status,location,mime,buffer:Buffer.alloc(0)}));
        return;
      }
      const declared=Number(response.headers["content-length"]||0);
      if(declared>MAX_DOWNLOAD_BYTES){
        req.destroy(new Error("模型返回图片超过 30MB 限制"));
        return;
      }
      response.on("data",(chunk:Buffer)=>{
        total+=chunk.length;
        if(total>MAX_DOWNLOAD_BYTES){
          req.destroy(new Error("模型返回图片超过 30MB 限制"));
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      response.on("aborted",()=>finish(()=>reject(Object.assign(new Error("图片下载连接被中途关闭"),{code:"ECONNRESET"}))));
      response.on("error",error=>finish(()=>reject(error)));
      response.on("end",()=>finish(()=>resolve({status,location,mime,buffer:Buffer.concat(chunks,total)})));
    });
    const timer=setTimeout(()=>req.destroy(Object.assign(new Error(`图片下载超过 ${Math.round(timeoutMs/1000)} 秒未完成`),{code:"ETIMEDOUT"})),timeoutMs);
    const onAbort=()=>req.destroy(Object.assign(new Error("下载已取消"),{name:"AbortError"}));
    const finish=(fn:()=>void)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      if(signal)signal.removeEventListener("abort",onAbort);
      fn();
    };
    if(signal){
      if(signal.aborted){onAbort();return}
      signal.addEventListener("abort",onAbort,{once:true});
    }
    req.on("socket",socket=>socket.setKeepAlive(true,15_000));
    req.on("error",error=>finish(()=>reject(error)));
    req.end();
  });
}

async function curlDownloadBuffer(url:URL,timeoutMs:number,signal?:AbortSignal,proxyUrl?:string){
  const prefix=path.join(os.tmpdir(),`cbv-dl-${crypto.randomUUID()}`);
  const headerPath=`${prefix}.hdr`,bodyPath=`${prefix}.bin`;
  try{
    const maxSeconds=Math.max(15,Math.ceil(timeoutMs/1000));
    const connectSeconds=Math.min(12,maxSeconds);
    const args=[
      "-sS","--show-error","--http1.1","--proto","=https","--max-redirs","0",
      "--connect-timeout",String(connectSeconds),
      "--speed-limit","2048","--speed-time","12",
      "--max-time",String(maxSeconds),
      "--max-filesize",String(MAX_DOWNLOAD_BYTES),
      "-H","Accept: image/jpeg,image/png,image/webp",
      "-D",headerPath,"-o",bodyPath,"-w","%{http_code}",
      ...(proxyUrl?["-x",proxyUrl]:["--noproxy","*"]),
      url.toString(),
    ];
    const codeText=await new Promise<string>((resolve,reject)=>{
      execFile("curl",args,{signal,maxBuffer:1024*64,windowsHide:true},(error,stdout,stderr)=>{
        if(error){
          const detail=(stderr||error.message||"curl 下载失败").trim();
          reject(Object.assign(new Error(detail),{code:(error as NodeJS.ErrnoException).code}));
          return;
        }
        resolve(stdout.trim());
      });
    });
    const status=Number(codeText)||0;
    const rawHeaders=await fs.readFile(headerPath,"utf8").catch(()=>"");
    let location:string|undefined,mime="";
    for(const line of rawHeaders.split(/\r?\n/)){
      const match=line.match(/^([^:]+):\s*(.*)$/);
      if(!match)continue;
      const key=match[1].toLowerCase(),val=match[2].trim();
      if(key==="location")location=val;
      if(key==="content-type")mime=val;
    }
    const buffer=[301,302,303,307,308].includes(status)?Buffer.alloc(0):await fs.readFile(bodyPath).catch(()=>Buffer.alloc(0));
    return {status,location,mime,buffer};
  }finally{
    await Promise.all([fs.rm(headerPath,{force:true}),fs.rm(bodyPath,{force:true})]).catch(()=>{});
  }
}

async function downloadImageWithFetch(url:URL,timeoutMs:number,signal?:AbortSignal){
  const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs);
  const response=await fetch(url,{signal:requestSignal,redirect:"manual",headers:{Accept:"image/jpeg,image/png,image/webp"}});
  if([301,302,303,307,308].includes(response.status)){
    return {status:response.status,location:response.headers.get("location")||undefined,mime:"",buffer:Buffer.alloc(0)};
  }
  if(!response.ok)throw new Error(`下载生成图片失败：HTTP ${response.status}`);
  return {status:response.status,location:undefined,mime:response.headers.get("content-type")||"",buffer:await readLimited(response)};
}

async function downloadImageOnce(raw:string,signal?:AbortSignal,trustedHostname?:string,preferFetch=false){
  let current=raw;
  const attemptTimeoutMs=Math.min(timeout(),DOWNLOAD_ATTEMPT_TIMEOUT_MS);
  for(let redirect=0;redirect<=5;redirect++){
    const url=await assertPublicRemoteUrl(current,trustedHostname);
    const proxyUrl=resolveHttpProxyForUrl(url.toString());
    // 桌面端代理/Clash Fake-IP 环境下，undici fetch 默认只有 10 秒建连上限且不走 macOS 系统代理，
    // 容易在 TOS/CDN 握手时 ECONNRESET 或 UND_ERR_CONNECT_TIMEOUT。优先走带系统代理隧道的
    // HTTP/1.1 socket，失败时自动切换系统 curl（Native TLS/代理）或直连通道。
    let res:{status:number;location?:string;mime:string;buffer:Buffer}|undefined;
    const channels:Array<()=>Promise<{status:number;location?:string;mime:string;buffer:Buffer}>>=preferFetch
      ?[
          ()=>curlDownloadBuffer(url,attemptTimeoutMs,signal,proxyUrl),
          ...(proxyUrl?[()=>curlDownloadBuffer(url,attemptTimeoutMs,signal,undefined)]:[]),
          ()=>httpsDownloadBuffer(url,attemptTimeoutMs,signal,undefined),
          ()=>downloadImageWithFetch(url,attemptTimeoutMs,signal),
        ]
      :[
          ()=>httpsDownloadBuffer(url,attemptTimeoutMs,signal,proxyUrl),
          ()=>curlDownloadBuffer(url,attemptTimeoutMs,signal,proxyUrl),
          ...(proxyUrl?[()=>curlDownloadBuffer(url,attemptTimeoutMs,signal,undefined)]:[]),
          ()=>downloadImageWithFetch(url,attemptTimeoutMs,signal),
        ];
    let channelError:unknown;
    for(const runChannel of channels){
      try{
        res=await runChannel();
        break;
      }catch(err){
        channelError=err;
        if(signal?.aborted||!retryableImageDownloadError(err))throw err;
      }
    }
    if(!res)throw channelError||new Error("下载生成图片失败");
    if([301,302,303,307,308].includes(res.status)){
      if(!res.location)throw new Error("模型图片跳转地址缺失");
      current=new URL(res.location,url).toString();continue;
    }
    if(res.status<200||res.status>=300)throw new Error(`下载生成图片失败：HTTP ${res.status}`);
    return {buffer:res.buffer,mime:res.mime};
  }
  throw new Error("模型图片地址跳转次数过多");
}
export async function downloadImage(raw:string,signal?:AbortSignal,trustedHostname?:string){
  let lastError:unknown;
  for(let attempt=1;attempt<=3;attempt++){
    try{return await downloadImageOnce(raw,signal,trustedHostname,attempt===2)}catch(error){
      lastError=error;
      // 这里只重复下载同一个服务商结果 URL，不会再次调用图片生成模型。
      // 用户主动取消、地址校验失败以及确定性的 4xx 均不重复请求。
      if(signal?.aborted||attempt===3||!retryableImageDownloadError(error)){
        throw new Error(`下载生成图片失败：${unwrapDownloadError(error)}`,{cause:error});
      }
      await new Promise(resolve=>setTimeout(resolve,attempt*600));
    }
  }
  throw new Error(`下载生成图片失败：${unwrapDownloadError(lastError)}`,{cause:lastError});
}
/**
 * 仅供服务端已经完成 URL 路径校验的固定官方资源域名使用。
 * 桌面端的 Fake-IP/企业代理有时会把公共 CDN 解析为保留网段，通用下载器会
 * 正确地拒绝它；这里通过精确主机白名单放行，并在每次重定向后重新核对主机。
 */
export async function downloadAllowlistedImage(raw:string,allowedHostnames:readonly string[],signal?:AbortSignal){
  const allowed=new Set(allowedHostnames.map(item=>item.trim().toLowerCase()).filter(Boolean));
  if(!allowed.size)throw new Error("商品图片下载白名单为空");
  let current=raw;
  const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeout())]):AbortSignal.timeout(timeout());
  for(let redirect=0;redirect<=5;redirect++){
    const url=validateRemoteImageUrl(current),hostname=url.hostname.toLowerCase();
    if(!allowed.has(hostname))throw new Error("商品图片跳转到了未授权的资源域名");
    const response=await fetch(url,{signal:requestSignal,redirect:"manual",headers:{Accept:"image/jpeg,image/png,image/webp"}});
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get("location");if(!location)throw new Error("商品图片跳转地址缺失");
      current=new URL(location,url).toString();continue;
    }
    if(!response.ok)throw new Error(`下载商品图片失败：HTTP ${response.status}`);
    const mime=response.headers.get("content-type")||"";
    return {buffer:await readLimited(response),mime};
  }
  throw new Error("商品图片地址跳转次数过多");
}
export async function localImage(url:string){
  const indexedPrefix="/api/image-index/";
  if(url.startsWith(indexedPrefix))return (await readIndexedImage(decodeURIComponent(url.slice(indexedPrefix.length)))).buffer;
  const prefix="/api/files/";
  if(!url.startsWith(prefix))throw new Error("只能读取工作台持久化图片或已登记的本地原图");
  return readOutput(url.slice(prefix.length).split("/").map(decodeURIComponent));
}
export const toDataUrl=(b:Buffer,mime="image/jpeg")=>`data:${mime};base64,${b.toString("base64")}`;
export async function moveProjectToTrash(sku:string,projectId:string){const source=path.resolve(root,safeSegment(sku));try{await fs.access(source)}catch{return false}const trash=path.resolve(root,".trash",`${safeSegment(projectId)}-${Date.now()}`);await fs.mkdir(path.dirname(trash),{recursive:true});await fs.rename(source,trash);return true}
export async function moveFileToTrash(url:string,projectId:string){const prefix="/api/files/";if(!url.startsWith(prefix))return false;const parts=url.slice(prefix.length).split("/").map(decodeURIComponent);if(parts.some(x=>x!==safeSegment(x)))throw new Error("非法文件路径");const batch=path.resolve(root,".trash",`${safeSegment(projectId)}-${Date.now()}`),source=path.resolve(root,...parts),target=path.resolve(batch,...parts.slice(1));if(!source.startsWith(root+path.sep))throw new Error("非法文件路径");await fs.mkdir(path.dirname(target),{recursive:true});let moved=false;await fs.rename(source,target).then(()=>{moved=true}).catch(()=>{});if(moved)await durableWriteFile(path.join(batch,".intentional-delete"),Buffer.from(new Date().toISOString())).catch(()=>{});return moved}
export async function moveFilesToTrashStrict(urls:string[],projectId:string){const prefix="/api/files/",batch=`${safeSegment(projectId)}-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,batchPath=path.resolve(root,".trash",batch),moved:{source:string;target:string}[]=[];try{for(const url of [...new Set(urls)]){if(!url.startsWith(prefix))throw new Error("只能清理工作台持久化素材");const parts=url.slice(prefix.length).split("/").map(decodeURIComponent);if(!isSafeStoredPath(parts))throw new Error("非法素材路径");const source=path.resolve(root,...parts),target=path.resolve(batchPath,...parts);if(!source.startsWith(root+path.sep)||!target.startsWith(root+path.sep))throw new Error("非法素材路径");try{await fs.access(source)}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")continue;throw error}await fs.mkdir(path.dirname(target),{recursive:true});await fs.rename(source,target);moved.push({source,target})}if(moved.length)await durableWriteFile(path.join(batchPath,".intentional-delete"),Buffer.from(new Date().toISOString()));return moved.length}catch(error){for(const item of moved.reverse()){await fs.mkdir(path.dirname(item.source),{recursive:true}).catch(()=>{});await fs.rename(item.target,item.source).catch(()=>{})}throw new Error(`清理素材文件失败：${error instanceof Error?error.message:"文件系统错误"}`)}}
export async function movePoseLibraryFileToTrash(url:string){
  const prefix="/api/files/";if(!url.startsWith(prefix))throw new Error("只能清理工作台姿势库文件");
  const parts=url.slice(prefix.length).split("/").map(decodeURIComponent);
  if(!isSafeStoredPath(parts)||parts[0]!=="pose-library")throw new Error("非法姿势库路径");
  const source=path.resolve(root,...parts),target=path.resolve(root,".trash","pose-library",`${Date.now()}-${crypto.randomUUID()}`,...parts.slice(1));
  if(!source.startsWith(root+path.sep)||!target.startsWith(root+path.sep))throw new Error("非法姿势库路径");
  try{await fs.access(source)}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return false;throw error}
  await fs.mkdir(path.dirname(target),{recursive:true});await fs.rename(source,target);return true;
}
async function dirSize(dir:string):Promise<number>{try{const entries=await fs.readdir(dir,{withFileTypes:true});let total=0;for(const e of entries){const p=path.join(dir,e.name);total+=e.isDirectory()?await dirSize(p):(await fs.stat(p)).size}return total}catch{return 0}}
export async function storageStats(){const trash=await dirSize(path.join(root,".trash")),cache=await dirSize(path.join(root,".cache"));return {outputsBytes:Math.max(0,(await dirSize(root))-trash-cache),trashBytes:trash,cacheBytes:cache,outputPath:root}}
export async function emptyTrash(){const trash=path.join(root,".trash");await fs.rm(trash,{recursive:true,force:true});await fs.mkdir(trash,{recursive:true})}
export async function emptyOutputCache(){const cache=path.join(root,".cache");await fs.rm(cache,{recursive:true,force:true});await fs.mkdir(cache,{recursive:true})}
