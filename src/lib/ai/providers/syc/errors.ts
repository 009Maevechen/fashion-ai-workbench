export async function readSycResponse(response:Response){
  const text=await response.text();
  if(/^\s*<!doctype html|^\s*<html/i.test(text))throw new Error("SYC 中转站返回了 HTML 页面，可能被网关或 Cloudflare 拦截");
  let data:unknown;
  try{data=JSON.parse(text)}catch{
    const type=response.headers.get("content-type")||"未知类型",requestId=response.headers.get("x-oneapi-request-id")||response.headers.get("x-request-id")||"";
    if(!response.ok){
      const suffix=requestId?`，请求 ID ${requestId}`:"";
      if(response.status===499)throw new Error(`SYC 图片网关在返回结果前中断了请求（HTTP 499${suffix}）`);
      throw new Error(`SYC 请求失败（HTTP ${response.status}，${type}${suffix}）：${text.trim().slice(0,300)||"空响应"}`);
    }
    throw new Error(`SYC 中转站返回的不是有效 JSON（HTTP ${response.status}，${type}）`)
  }
  if(!response.ok){
    const item=data as {error?:string|{message?:string};message?:string};
    const detail=typeof item.error==="string"?item.error:item.error?.message||item.message;
    if(response.status===401)throw new Error("SYC 认证失败：API Key 无效（HTTP 401）");
    if(response.status===403)throw new Error("SYC 认证失败：当前 API Key 没有权限（HTTP 403）");
    if(response.status===404)throw new Error("SYC 地址或模型接口不存在（HTTP 404）");
    if(response.status>=500)throw new Error(`SYC 服务端错误（HTTP ${response.status}）：${detail||"请稍后重试"}`);
    throw new Error(`SYC 请求失败（HTTP ${response.status}）：${detail||"未知错误"}`);
  }
  return data;
}
/** 失败时记录能区分 CDN、网关和源站的响应头，便于向 SYC 定位是哪一层中断的请求。 */
export function sycResponseTrace(response:Response){
  const names=["server","via","x-cache","x-oneapi-request-id","x-request-id","cf-ray","content-type","content-length","date"];
  const found=names.map(name=>[name,response.headers.get(name)] as const).filter(([,value])=>value).map(([name,value])=>`${name}=${value}`);
  return found.length?`响应头 ${found.join("，")}`:"响应头为空";
}
export function sycNetworkError(error:unknown){
  if(error instanceof Error&&(error.name==="TimeoutError"||error.name==="AbortError"))return new Error("SYC 请求超时，请检查网络或调大请求超时");
  return new Error(`无法连接 SYC 中转站：${error instanceof Error?error.message:"网络错误"}`);
}
