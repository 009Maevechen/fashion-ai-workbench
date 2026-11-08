import "server-only";

export async function runTryOnVisionAnalysis<T>(work: () => Promise<T>) {
  // 视觉识别也可能计费。服务商 5xx 或返回异常时直接把真实错误交给用户，
  // 不在业务层自动再次调用；只有用户明确操作才会产生下一次识别请求。
  return work();
}
