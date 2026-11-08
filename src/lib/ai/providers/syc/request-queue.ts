type SycRequestQueueGlobal=typeof globalThis&{__sycRequestTail?:Promise<void>};
const state=globalThis as SycRequestQueueGlobal;

/**
 * 失败后到下一张提交之间的间隔。实测 SYC 在一次 499 之后 0.1 秒内收到的下一张
 * 会被立即拒绝（上传都来不及完成），间隔约 0.7 秒的再下一张则正常。
 */
export const SYC_FAILURE_COOLDOWN_MS=3000;

/**
 * SYC 的图片编辑网关对并发大文件请求不稳定；只串行化真实网络调用，不阻塞其他提供商。
 * request 必须覆盖完整的请求生命周期（含读取响应体），否则流式响应还在传输时
 * 下一张就会被放行。失败只会推迟下一张的提交，不会重试本张。
 */
export async function serializeSycRequest<T>(request:()=>Promise<T>,cooldownAfterFailureMs=SYC_FAILURE_COOLDOWN_MS):Promise<T>{
  const previous=state.__sycRequestTail||Promise.resolve();
  let release!:()=>void;
  state.__sycRequestTail=new Promise<void>(resolve=>{release=resolve});
  await previous.catch(()=>{});
  let failed=false;
  try{return await request()}catch(error){failed=true;throw error}finally{
    if(failed&&cooldownAfterFailureMs>0)setTimeout(release,cooldownAfterFailureMs);else release();
  }
}
