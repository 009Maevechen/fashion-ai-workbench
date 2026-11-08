import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * 当前正在执行的后台操作。runOne 创建生成任务时用它立刻把任务挂到原始请求上，
 * 不用等整组生成和生成后质检都结束；否则这段时间（以及应用中途重启后）单张重试会找不到原始请求。
 */
const storage = new AsyncLocalStorage<{ operationId: string }>();

export function runInOperation<T>(operationId: string, work: () => Promise<T>) {
  return storage.run({ operationId }, work);
}

export function currentOperationId() {
  return storage.getStore()?.operationId;
}
