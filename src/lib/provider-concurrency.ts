export type SlotPriority = "high" | "normal";

type Waiter = {
  priority: SlotPriority;
  resolve: () => void;
};

type ConcurrencyState = {
  max: number;
  running: number;
  consecutiveHighGrants: number;
  queue: Waiter[];
};

const MAX_CONSECUTIVE_HIGH_PRIORITY = 2;

type GlobalRuntime = typeof globalThis & {
  __workbenchProviderSemaphore?: Map<string, ConcurrencyState>;
};
const globalState =
  (globalThis as GlobalRuntime).__workbenchProviderSemaphore ??
  new Map<string, ConcurrencyState>();
(globalThis as GlobalRuntime).__workbenchProviderSemaphore = globalState;

function slot(key: string, max: number): ConcurrencyState {
  const safeMax = Math.max(1, Math.floor(max));
  const existing = globalState.get(key);
  if (existing) {
    // 同一服务先以标准模式启动、之后切到快速模式时允许安全提高上限。
    // 只升不降，避免运行中的任务因动态缩容产生计数错乱。
    existing.max = Math.max(existing.max, safeMax);
    return existing;
  }
  const created: ConcurrencyState = {
    max: safeMax,
    running: 0,
    consecutiveHighGrants: 0,
    queue: [],
  };
  globalState.set(key, created);
  return created;
}

function dequeueNext(s: ConcurrencyState): Waiter | undefined {
  if (!s.queue.length) return undefined;
  const highIdx = s.queue.findIndex((item) => item.priority === "high");
  const normalIdx = s.queue.findIndex((item) => item.priority === "normal");

  // 换装（high）优先获得下一个可用名额；但连续放行达到上限且存在普通等待任务时，
  // 必须放行等待最久的普通任务，避免三姿势/复色长期饥饿。
  if (highIdx >= 0) {
    if (normalIdx >= 0 && s.consecutiveHighGrants >= MAX_CONSECUTIVE_HIGH_PRIORITY) {
      s.consecutiveHighGrants = 0;
      return s.queue.splice(normalIdx, 1)[0];
    }
    s.consecutiveHighGrants += 1;
    return s.queue.splice(highIdx, 1)[0];
  }
  s.consecutiveHighGrants = 0;
  return s.queue.shift();
}

async function acquireSingleSlot(
  key: string,
  max: number,
  priority: SlotPriority,
): Promise<() => void> {
  const s = slot(key, max);
  const release = () => {
    s.running = Math.max(0, s.running - 1);
    const next = dequeueNext(s);
    if (next) next.resolve();
  };
  if (s.running < s.max) {
    s.running += 1;
    if (priority === "high") s.consecutiveHighGrants += 1;
    else s.consecutiveHighGrants = 0;
    return release;
  }
  await new Promise<void>((resolve) => {
    s.queue.push({ priority, resolve });
  });
  s.running += 1;
  return release;
}

export type AcquireSlotOptions = {
  priority?: SlotPriority;
  /** 同一服务商账户的统一总并发键，防止换装/姿势/复色使用不同队列键叠加超限。 */
  accountKey?: string;
  /** 账户级总并发上限（默认与当前 max 一致）。 */
  accountMax?: number;
};

/**
 * Provider 级并发信号量（带等待耗时与账户级总并发保护）：
 * - 先申请账户级总名额，再申请具体通道/模型名额；
 * - 换装（priority="high"）优先获取下一个可用名额，同时防饥饿保护非换装任务；
 * - 返回真实 waitMs 供 JobTiming.providerWaitMs 记录。
 */
export async function acquireProviderSlotWithMetrics(
  key: string,
  max = 2,
  options: AcquireSlotOptions = {},
): Promise<{ release: () => void; waitMs: number }> {
  const priority = options.priority ?? "normal";
  const waitStarted = Date.now();
  const hasDistinctAccount = Boolean(options.accountKey && options.accountKey !== key);
  let releaseAccount: (() => void) | undefined;
  if (hasDistinctAccount) {
    releaseAccount = await acquireSingleSlot(
      options.accountKey!,
      options.accountMax ?? max,
      priority,
    );
  }
  let releaseKey: (() => void) | undefined;
  try {
    releaseKey = await acquireSingleSlot(key, max, priority);
  } catch (error) {
    releaseAccount?.();
    throw error;
  }
  let released = false;
  return {
    waitMs: Date.now() - waitStarted,
    release: () => {
      if (released) return;
      released = true;
      releaseKey?.();
      releaseAccount?.();
    },
  };
}

/** 向后兼容的并发信号量入口。 */
export async function acquireProviderSlot(
  key: string,
  max = 2,
  options: AcquireSlotOptions = {},
): Promise<() => void> {
  const { release } = await acquireProviderSlotWithMetrics(key, max, options);
  return release;
}

export function providerConcurrencyState(
  key: string,
  max = 2,
): { maxConcurrency: number; runningTasks: number; queuedTasks: number } {
  const s = slot(key, max);
  return { maxConcurrency: s.max, runningTasks: s.running, queuedTasks: s.queue.length };
}

/** 仅用于测试重置信号量状态。 */
export function resetProviderConcurrencyForTests() {
  globalState.clear();
}
