import "server-only";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getModel } from "./config";
import type { GenerationMode, GenerationWorkflow } from "./types";
import type {
  ApiProviderPublic,
  ApiProviderSecretRecord,
  ApiProviderType,
  ModelSlot,
  ModelWorkflowType,
  ProviderRuntimeConfig,
  ProviderModelAccess,
  ProviderTestStatus,
  SycConfigInput,
  SycConfigPublic,
  SycTestStatus,
  WorkflowModelBindings,
  WorkflowModelSelection,
  WorkflowRuntimeModel,
  WorkflowRuntimeSummary,
} from "./provider-settings-types";
import {
  blocksImageGeneration,
  classifyProviderModelError,
  isOverdueBalanceError,
  modelAccessFailureMessage,
  normalizeStoredProviderStatus,
} from "./provider-model-status";
import { listJobs } from "../db";
import { EMPTY_WORKFLOW_BINDINGS } from "./provider-settings-types";
import { normalizeSycBaseUrl, SYC_DEFAULT_BASE_URL } from "./providers/syc/config";
import { runtimeDataDir } from "../runtime-paths";
import { requiredCapabilitiesForModel, capabilitiesMatch, inferCapabilities, missingCapabilities, CAPABILITY_LABELS } from "./model-capabilities";
import {durableWriteJson} from "../durable-json";
import { syncSycImageWorkflowBindings } from "./syc-model-binding";
import { patchWorkflowBinding } from "./workflow-binding-patch";
import { mimoPayAsYouGoKeyError } from "./provider-contracts";
import {
  decryptProviderSecret,
  encryptProviderSecret,
  migrateProviderSecret,
  type ProviderEncryptionKey,
} from "./provider-key-crypto";

type SettingsStore = {
  version: 1;
  apiProviders: ApiProviderSecretRecord[];
  workflowModelBindings: WorkflowModelBindings;
};
type ProviderInput = {
  name: string;
  type: ApiProviderType;
  baseUrl: string;
  apiKey?: string;
  defaultModel: string;
  enabled?: boolean;
  notes?: string;
};

const dataDir = runtimeDataDir();
const settingsFile = path.join(dataDir, "model-settings.json");
const keyFile = path.join(dataDir, ".provider-settings.key");
let mutationQueue = Promise.resolve();

const defaults = (): SettingsStore => ({
  version: 1,
  apiProviders: [],
  workflowModelBindings: structuredClone(EMPTY_WORKFLOW_BINDINGS),
});
const cleanBindings = (
  value?: Partial<WorkflowModelBindings>,
): WorkflowModelBindings => ({
  tryon: { ...(value?.tryon || {}) },
  pose: { ...(value?.pose || {}) },
  recolor: { ...(value?.recolor || {}) },
  product: { ...(value?.product || {}) },
  qc: { ...(value?.qc || {}) },
  research: { ...(value?.research || {}) },
  assistant: { ...(value?.assistant || {}) },
  correction: { ...(value?.correction || {}) },
  "prompt-optimize": { ...(value?.["prompt-optimize"] || {}) },
});

async function readStore(): Promise<SettingsStore> {
  try {
    const parsed = JSON.parse(
      await fs.readFile(settingsFile, "utf8"),
    ) as Partial<SettingsStore>;
    return {
      version: 1,
      apiProviders: Array.isArray(parsed.apiProviders)
        ? parsed.apiProviders
        : [],
      workflowModelBindings: cleanBindings(parsed.workflowModelBindings),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.error("模型设置文件无法读取，将使用空配置");
    return defaults();
  }
}

let migrationPromise: Promise<void> | undefined;
async function ensureEncryptionMigration() {
  if (!process.env.PROVIDER_SETTINGS_SECRET?.trim()) return;
  if (!migrationPromise) {
    migrationPromise = mutationQueue.then(async () => {
      const store = await readStore();
      const candidates = await encryptionKeys();
      let changed = false;
      for (const record of store.apiProviders) {
        if (!record.encryptedApiKey) continue;
        try {
          const migrated = migrateProviderSecret(
            record.encryptedApiKey,
            candidates,
          );
          if (migrated.migrated) {
            record.encryptedApiKey = migrated.payload;
            changed = true;
          }
        } catch {
          // Keep genuinely unreadable records unchanged so the UI can ask the
          // user for that provider's key without damaging other providers.
        }
      }
      if (changed) await durableWriteJson(settingsFile, store);
    });
    mutationQueue = migrationPromise.catch(() => undefined);
  }
  await migrationPromise;
}

async function loadStore() {
  await ensureEncryptionMigration();
  return readStore();
}

async function mutate<T>(fn: (store: SettingsStore) => T | Promise<T>) {
  await ensureEncryptionMigration();
  let result!: T;
  mutationQueue = mutationQueue.then(async () => {
    const store = await readStore();
    result = await fn(store);
    await fs.mkdir(dataDir, { recursive: true });
    await durableWriteJson(settingsFile,store);
  });
  await mutationQueue;
  return result;
}

async function encryptionKeys(): Promise<ProviderEncryptionKey[]> {
  const configured = process.env.PROVIDER_SETTINGS_SECRET?.trim();
  const primary = configured
    ? crypto.createHash("sha256").update(configured).digest()
    : undefined;
  let stored: Buffer | undefined;
  try {
    stored = Buffer.from(
      (await fs.readFile(keyFile, "utf8")).trim(),
      "base64",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (stored && stored.length !== 32) {
    if (!primary) throw new Error("API Key 本地主密钥损坏，无法安全读取配置");
    stored = undefined;
  }
  if (!primary) {
    if (!stored) {
      stored = crypto.randomBytes(32);
      await fs.mkdir(dataDir, { recursive: true });
      await fs.writeFile(keyFile, stored.toString("base64"), { mode: 0o600 });
    }
    return [{ key: stored, source: "primary" }];
  }
  return [
    { key: primary, source: "primary" },
    ...(stored && !stored.equals(primary)
      ? ([{ key: stored, source: "legacy" }] as ProviderEncryptionKey[])
      : []),
  ];
}

async function encrypt(secret: string) {
  return encryptProviderSecret(secret, (await encryptionKeys())[0].key);
}
async function decryptWithSource(payload: string) {
  return decryptProviderSecret(payload, await encryptionKeys());
}
async function decryptRecord(record: ApiProviderSecretRecord) {
  const encrypted = record.encryptedApiKey;
  const result = await decryptWithSource(encrypted);
  if (result.source === "legacy" && process.env.PROVIDER_SETTINGS_SECRET?.trim())
    await mutate(async (store) => {
      const current = store.apiProviders.find((item) => item.id === record.id);
      if (current?.encryptedApiKey === encrypted)
        current.encryptedApiKey = await encrypt(result.secret);
    });
  return result.secret;
}
function maskKey(key: string) {
  if (!key) return "未配置";
  if (key.length <= 8) return `${key.slice(0, 2)}••••${key.slice(-2)}`;
  return `${key.slice(0, 4)}••••••${key.slice(-4)}`;
}
function latestProviderSuccessAt(record?: ApiProviderSecretRecord): string {
  if (!record) return "";
  const timestamps: string[] = [];
  if (record.lastImageTestStatus === "success" && record.lastImageTestAt) {
    timestamps.push(record.lastImageTestAt);
  }
  if (record.lastVisionTestStatus === "success" && record.lastVisionTestAt) {
    timestamps.push(record.lastVisionTestAt);
  }
  for (const access of Object.values(record.modelStatuses || {})) {
    const status = normalizeStoredProviderStatus(access.status, access.error);
    if (status === "success" && access.checkedAt) {
      timestamps.push(access.checkedAt);
    }
  }
  return timestamps.sort((a, b) => b.localeCompare(a))[0] || "";
}

function isSupersededOverdueAccess(
  access: ProviderModelAccess | undefined,
  successAt: string,
): boolean {
  if (!access || !successAt) return false;
  const status = normalizeStoredProviderStatus(access.status, access.error);
  return (
    status === "rate_limited" &&
    isOverdueBalanceError(access.error) &&
    successAt >= access.checkedAt
  );
}

function clearStaleOverdueStatuses(
  record: ApiProviderSecretRecord,
  recoveredAt: string,
) {
  if (
    record.lastImageTestError &&
    isOverdueBalanceError(record.lastImageTestError) &&
    (record.lastImageTestAt || "") <= recoveredAt
  ) {
    record.lastImageTestError = undefined;
    record.lastImageTestStatus = "untested";
  }
  if (
    record.lastError &&
    isOverdueBalanceError(record.lastError) &&
    (record.lastTestAt || "") <= recoveredAt
  ) {
    record.lastError = undefined;
    record.lastTestStatus = "untested";
  }
  if (!record.modelStatuses) return;
  for (const [model, access] of Object.entries(record.modelStatuses)) {
    if (isSupersededOverdueAccess(access, recoveredAt)) {
      record.modelStatuses[model] = {
        status: "untested",
        checkedAt: recoveredAt,
        source: "image_test",
      };
    }
  }
}

function publicProvider(record: ApiProviderSecretRecord): ApiProviderPublic {
  const successAt = latestProviderSuccessAt(record);
  const modelStatuses = record.modelStatuses
    ? Object.fromEntries(
        Object.entries(record.modelStatuses).map(([model, access]) => [
          model,
          isSupersededOverdueAccess(access, successAt)
            ? {
                status: "untested" as const,
                checkedAt: successAt,
                source: access.source,
              }
            : {
                ...access,
                status: normalizeStoredProviderStatus(access.status, access.error),
              },
        ]),
      )
    : undefined;
  const rawImageStatus =
    record.lastImageTestStatus === "incomplete"
      ? "incomplete"
      : normalizeStoredProviderStatus(
          record.lastImageTestStatus,
          record.lastImageTestError,
        );
  const imageOverdueSuperseded =
    Boolean(record.lastImageTestError) &&
    isOverdueBalanceError(record.lastImageTestError) &&
    Boolean(successAt) &&
    successAt >= (record.lastImageTestAt || "");
  return {
    id: record.id,
    name: record.name,
    type: record.type,
    baseUrl: record.baseUrl,
    apiKeyMasked: record.apiKeyMasked,
    hasApiKey: Boolean(record.encryptedApiKey),
    defaultModel: record.defaultModel,
    enabled: record.enabled,
    notes: record.notes,
    lastTestStatus: record.lastTestStatus,
    lastTestAt: record.lastTestAt,
    lastError: record.lastError,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    imageModel: record.imageModel,
    visionModel: record.visionModel,
    chatModel: record.chatModel,
    stream: record.stream,
    partialImages: record.partialImages,
    returnBase64: record.returnBase64,
    codexCliCompatible: record.codexCliCompatible,
    timeoutSeconds: record.timeoutSeconds,
    lastImageTestStatus: imageOverdueSuperseded ? "untested" : rawImageStatus,
    lastImageTestAt: record.lastImageTestAt,
    lastImageTestError: imageOverdueSuperseded ? undefined : record.lastImageTestError,
    lastVisionTestStatus: record.lastVisionTestStatus,
    lastVisionTestAt: record.lastVisionTestAt,
    lastVisionTestError: record.lastVisionTestError,
    lastVisionTestLatencyMs: record.lastVisionTestLatencyMs,
    lastTestLatencyMs: record.lastTestLatencyMs,
    modelStatuses,
  };
}
function validateUrl(raw: string) {
  if (!raw.trim()) throw new Error("Base URL 不能为空");
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Base URL 不是有效网址");
  }
  if (!["https:", "http:"].includes(url.protocol))
    throw new Error("Base URL 只支持 HTTP 或 HTTPS");
  if (
    url.protocol === "http:" &&
    !["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  )
    throw new Error("非本机 API 必须使用 HTTPS");
  if (url.username || url.password)
    throw new Error("Base URL 不得包含账号或密码");
  return url.toString().replace(/\/$/, "");
}
function validateInput(input: ProviderInput, requireKey = true) {
  if (!input.name.trim()) throw new Error("配置名称不能为空");
  if (!input.defaultModel.trim()) throw new Error("默认模型不能为空");
  if (requireKey && !input.apiKey?.trim()) throw new Error("API Key 不能为空");
  const baseUrl = validateUrl(input.baseUrl);
  const keyError = mimoPayAsYouGoKeyError(baseUrl, input.apiKey);
  if (keyError) throw new Error(keyError);
  return {
    ...input,
    name: input.name.trim(),
    baseUrl,
    defaultModel: input.defaultModel.trim(),
    notes: input.notes?.trim() || undefined,
  };
}

export async function listApiProviders() {
  await ensureHistoricalModelStatuses();
  return (await loadStore()).apiProviders.map(publicProvider);
}
export async function getApiProvider(id: string) {
  const record = (await loadStore()).apiProviders.find(
    (item) => item.id === id,
  );
  return record ? publicProvider(record) : undefined;
}
export async function createApiProvider(input: ProviderInput) {
  const value = validateInput(input);
  const now = new Date().toISOString(),
    key = input.apiKey!.trim();
  return mutate(async (store) => {
    const record: ApiProviderSecretRecord = {
      id: crypto.randomUUID(),
      name: value.name,
      type: value.type,
      baseUrl: value.baseUrl,
      encryptedApiKey: await encrypt(key),
      apiKeyMasked: maskKey(key),
      defaultModel: value.defaultModel,
      enabled: value.enabled ?? true,
      notes: value.notes,
      lastTestStatus: "untested",
      lastImageTestStatus: "untested",
      createdAt: now,
      updatedAt: now,
    };
    store.apiProviders.push(record);
    return publicProvider(record);
  });
}
export async function updateApiProvider(
  id: string,
  input: Partial<ProviderInput>,
) {
  return mutate(async (store) => {
    const record = store.apiProviders.find((item) => item.id === id);
    if (!record) throw new Error("API 提供商不存在");
    const accessIdentityChanged = Boolean(
      input.apiKey?.trim() ||
        (input.baseUrl && input.baseUrl !== record.baseUrl) ||
        (input.type && input.type !== record.type),
    );
    const merged = validateInput(
      {
        name: input.name ?? record.name,
        type: input.type ?? record.type,
        baseUrl: input.baseUrl ?? record.baseUrl,
        apiKey: input.apiKey,
        defaultModel: input.defaultModel ?? record.defaultModel,
        enabled: input.enabled ?? record.enabled,
        notes: input.notes ?? record.notes,
      },
      false,
    );
    record.name = merged.name;
    record.type = merged.type;
    record.baseUrl = merged.baseUrl;
    record.defaultModel = merged.defaultModel;
    record.enabled = merged.enabled ?? record.enabled;
    record.notes = merged.notes;
    if (input.apiKey?.trim()) {
      record.encryptedApiKey = await encrypt(input.apiKey.trim());
      record.apiKeyMasked = maskKey(input.apiKey.trim());
    }
    if (!record.enabled)
      for (const workflow of ["product", "tryon", "pose", "recolor", "qc", "research", "assistant", "correction", "prompt-optimize"] as const) {
        if (store.workflowModelBindings[workflow].primary?.providerId === id)
          delete store.workflowModelBindings[workflow].primary;
        if (store.workflowModelBindings[workflow].fallback?.providerId === id)
          delete store.workflowModelBindings[workflow].fallback;
      }
    record.updatedAt = new Date().toISOString();
    record.lastTestStatus = "untested";
    record.lastTestAt = undefined;
    record.lastError = undefined;
    record.lastImageTestStatus = "untested";
    record.lastImageTestAt = undefined;
    record.lastImageTestError = undefined;
    record.lastVisionTestStatus = "untested";
    record.lastVisionTestAt = undefined;
    record.lastVisionTestError = undefined;
    record.lastVisionTestLatencyMs = undefined;
    if (accessIdentityChanged) record.modelStatuses = {};
    return publicProvider(record);
  });
}
export async function deleteApiProvider(id: string) {
  return mutate((store) => {
    const exists = store.apiProviders.some((item) => item.id === id);
    if (!exists) throw new Error("API 提供商不存在");
    store.apiProviders = store.apiProviders.filter((item) => item.id !== id);
    for (const workflow of ["product", "tryon", "pose", "recolor", "qc", "research", "assistant", "correction", "prompt-optimize"] as const) {
      const binding = store.workflowModelBindings[workflow];
      if (binding.primary?.providerId === id) delete binding.primary;
      if (binding.fallback?.providerId === id) delete binding.fallback;
    }
    return true;
  });
}
export async function updateProviderTestResult(
  id: string,
  kind: "connection" | "image" | "vision",
  status: ProviderTestStatus,
  error?: string,
  latencyMs?: number,
  testedModel?: string,
) {
  return mutate((store) => {
    const record = store.apiProviders.find((item) => item.id === id);
    if (!record) throw new Error("API 提供商不存在");
    const now = new Date().toISOString();
    if (status === "success" && (kind === "image" || kind === "vision")) {
      clearStaleOverdueStatuses(record, now);
    }
    if (kind === "connection") {
      record.lastTestStatus = status;
      record.lastTestAt = now;
      record.lastError = error;
    } else if (kind === "image") {
      record.lastImageTestStatus = status;
      record.lastImageTestAt = now;
      record.lastImageTestError = error;
      const model = testedModel?.trim() || record.imageModel || record.defaultModel;
      if (model)
        record.modelStatuses = {
          ...record.modelStatuses,
          [model]: {
            status,
            checkedAt: now,
            error,
            source: "image_test",
          },
        };
    } else {
      record.lastVisionTestStatus = status;
      record.lastVisionTestAt = now;
      record.lastVisionTestError = error;
      record.lastVisionTestLatencyMs = latencyMs;
    }
    record.updatedAt = now;
    return publicProvider(record);
  });
}

export async function updateProviderModelStatus(
  id: string,
  model: string,
  status: ProviderTestStatus,
  error?: string,
  source: ProviderModelAccess["source"] = "generation",
) {
  if (!id || id.startsWith("environment:")) return;
  return mutate((store) => {
    const record = store.apiProviders.find((item) => item.id === id);
    if (!record) return;
    const now = new Date().toISOString();
    if (status === "success") {
      clearStaleOverdueStatuses(record, now);
    }
    record.modelStatuses = {
      ...record.modelStatuses,
      [model]: { status, checkedAt: now, error, source },
    };
    record.lastImageTestStatus = status;
    record.lastImageTestAt = now;
    record.lastImageTestError = error;
    record.updatedAt = now;
  });
}

let modelStatusBackfillPromise: Promise<void> | undefined;
async function ensureHistoricalModelStatuses() {
  if (!modelStatusBackfillPromise)
    modelStatusBackfillPromise = (async () => {
      const [store, jobs] = await Promise.all([loadStore(), listJobs()]);
      const byId = new Map(store.apiProviders.map((item) => [item.id, item]));
      const byName = new Map(store.apiProviders.map((item) => [item.name, item]));
      const inferred = new Map<
        string,
        { model: string; access: ProviderModelAccess }
      >();
      for (const job of [...jobs].sort((left, right) =>
        (left.finishedAt || left.startedAt).localeCompare(
          right.finishedAt || right.startedAt,
        ),
      )) {
        const provider =
          (job.providerId && byId.get(job.providerId)) || byName.get(job.provider);
        if (!provider || !job.model) continue;
        const checkedAt = job.finishedAt || job.startedAt;
        let status: ProviderTestStatus | undefined;
        let error: string | undefined;
        if (job.outputImages.length) status = "success";
        else {
          error = job.errorMessage || job.error;
          if (error) {
            const classified = classifyProviderModelError(error);
            if (blocksImageGeneration(classified)) status = classified;
          }
        }
        if (!status) continue;
        inferred.set(`${provider.id}\u0000${job.model}`, {
          model: job.model,
          access: { status, checkedAt, error, source: "history" },
        });
      }
      if (!inferred.size) return;
      await mutate((current) => {
        for (const [key, value] of inferred) {
          const providerId = key.split("\u0000", 1)[0];
          const record = current.apiProviders.find((item) => item.id === providerId);
          if (!record) continue;
          const existing = record.modelStatuses?.[value.model];
          if (existing && existing.checkedAt >= value.access.checkedAt) continue;
          if (isSupersededOverdueAccess(value.access, latestProviderSuccessAt(record))) continue;
          record.modelStatuses = {
            ...record.modelStatuses,
            [value.model]: value.access,
          };
        }
      });
    })().catch((error) => {
      modelStatusBackfillPromise = undefined;
      console.error(
        "历史模型状态整理失败：",
        error instanceof Error ? error.message : "未知错误",
      );
    });
  await modelStatusBackfillPromise;
}

export const SYC_DEFAULTS = {
  name: "默认",
  baseUrl: SYC_DEFAULT_BASE_URL,
  imageModel: "gpt-image-2",
  visionModel: "",
  chatModel: "",
  stream: false,
  partialImages: 1,
  returnBase64: true,
  codexCliCompatible: false,
  timeoutSeconds: 600,
  enabled: true,
} as const;

function sycPublic(record?: ApiProviderSecretRecord): SycConfigPublic {
  const hasKey = Boolean(record?.encryptedApiKey),
    hasModel = Boolean(record?.imageModel || record?.defaultModel);
  return {
    id: record?.id || "syc-default",
    name: record?.name || SYC_DEFAULTS.name,
    providerType: "syc-openai-compatible",
    baseUrl: normalizeSycBaseUrl(record?.baseUrl || SYC_DEFAULTS.baseUrl),
    apiKeyConfigured: hasKey,
    apiKeyUnreadable: false,
    apiKeyMask: record?.apiKeyMasked
      ? `••••••••${record.apiKeyMasked.slice(-4)}`
      : "",
    imageModel:
      record?.imageModel || record?.defaultModel || SYC_DEFAULTS.imageModel,
    visionModel: record?.visionModel || SYC_DEFAULTS.visionModel,
    chatModel: record?.chatModel || SYC_DEFAULTS.chatModel,
    stream: record?.stream ?? SYC_DEFAULTS.stream,
    partialImages: record?.partialImages ?? SYC_DEFAULTS.partialImages,
    returnBase64: record?.returnBase64 ?? SYC_DEFAULTS.returnBase64,
    codexCliCompatible:
      record?.codexCliCompatible ?? SYC_DEFAULTS.codexCliCompatible,
    timeoutSeconds: record?.timeoutSeconds ?? SYC_DEFAULTS.timeoutSeconds,
    enabled: record?.enabled ?? SYC_DEFAULTS.enabled,
    lastTestStatus:
      record?.lastTestStatus ||
      (hasKey && hasModel ? "untested" : "incomplete"),
    lastTestAt: record?.lastTestAt,
    lastError: record?.lastError,
    lastImageTestStatus: record?.lastImageTestStatus || "untested",
    lastImageTestAt: record?.lastImageTestAt,
    lastImageTestError: record?.lastImageTestError,
    lastVisionTestStatus: record?.lastVisionTestStatus || "untested",
    lastVisionTestAt: record?.lastVisionTestAt,
    lastVisionTestError: record?.lastVisionTestError,
    lastVisionTestLatencyMs: record?.lastVisionTestLatencyMs,
    lastTestLatencyMs: record?.lastTestLatencyMs,
  };
}

export async function getSycConfig() {
  const record = (await loadStore()).apiProviders.find(
    (item) => item.type === "syc-openai-compatible",
  );
  const result = sycPublic(record);
  if (!record?.encryptedApiKey) return result;
  try {
    await decryptRecord(record);
    return result;
  } catch {
    return {
      ...result,
      apiKeyUnreadable: true,
      lastTestStatus: "failed" as const,
      lastError:
        "已保存的 SYC API Key 无法解密。请重新填写密钥并点击“保存配置”；只测试连接不会修复已保存配置。",
    };
  }
}

function validateSycInput(input: SycConfigInput, requireKey: boolean) {
  if (!input.name.trim()) throw new Error("配置名称不能为空");
  if (requireKey && !input.apiKey?.trim())
    throw new Error("SYC 授权码 / API Key 不能为空");
  if (!input.imageModel.trim()) throw new Error("图片模型不能为空");
  if (input.partialImages < 0 || input.partialImages > 3)
    throw new Error("中间步骤图像数必须在 0 到 3 之间");
  if (input.timeoutSeconds < 10 || input.timeoutSeconds > 900)
    throw new Error("请求超时必须在 10 到 900 秒之间");
  return {
    ...input,
    name: input.name.trim(),
    baseUrl: normalizeSycBaseUrl(input.baseUrl),
    imageModel: input.imageModel.trim(),
    visionModel: input.visionModel?.trim() || "",
    chatModel: input.chatModel?.trim() || "",
    apiKey: input.apiKey?.trim(),
  };
}

export async function saveSycConfig(input: SycConfigInput) {
  return mutate(async (store) => {
    let record = store.apiProviders.find(
      (item) => item.type === "syc-openai-compatible",
    );
    let storedKeyReadable = false;
    let storedKey: Awaited<ReturnType<typeof decryptWithSource>> | undefined;
    if (record?.encryptedApiKey) {
      try {
        storedKey = await decryptWithSource(record.encryptedApiKey);
        storedKeyReadable = Boolean(storedKey.secret);
      } catch {
        storedKeyReadable = false;
      }
    }
    const value = validateSycInput(input, !storedKeyReadable);
    if (!storedKeyReadable && !value.apiKey) {
      throw new Error("已保存的 SYC API Key 无法解密，请重新填写 API Key 后保存；临时连接测试不会替代保存");
    }
    const now = new Date().toISOString(),
      keyChanged = Boolean(value.apiKey),
      connectionChanged =
        !record ||
        record.baseUrl !== value.baseUrl ||
        keyChanged ||
        record.imageModel !== value.imageModel,
      visionChanged =
        !record ||
        record.baseUrl !== value.baseUrl ||
        keyChanged ||
        record.visionModel !== value.visionModel;
    if (!record) {
      const key = value.apiKey!;
      record = {
        id: crypto.randomUUID(),
        name: value.name,
        type: "syc-openai-compatible",
        baseUrl: value.baseUrl,
        encryptedApiKey: await encrypt(key),
        apiKeyMasked: maskKey(key),
        defaultModel: value.imageModel,
        enabled: value.enabled,
        notes: "SYC 中转站专用配置",
        lastTestStatus: "untested",
        createdAt: now,
        updatedAt: now,
      };
      store.apiProviders.push(record);
    } else {
      record.name = value.name;
      record.baseUrl = value.baseUrl;
      record.defaultModel = value.imageModel;
      record.enabled = value.enabled;
      if (value.apiKey) {
        record.encryptedApiKey = await encrypt(value.apiKey);
        record.apiKeyMasked = maskKey(value.apiKey);
      } else if (storedKey?.source === "legacy") {
        record.encryptedApiKey = await encrypt(storedKey.secret);
      }
      record.updatedAt = now;
    }
    record.imageModel = value.imageModel;
    record.visionModel = value.visionModel;
    record.chatModel = value.chatModel;
    record.stream = value.stream;
    record.partialImages = value.partialImages;
    record.returnBase64 = value.returnBase64;
    record.codexCliCompatible = value.codexCliCompatible;
    record.timeoutSeconds = value.timeoutSeconds;

    // SYC 弹窗定义的是该提供商当前图片模型；凡是已经明确绑定到这个
    // SYC 配置的图片工作流都应跟随保存值，不能继续悄悄调用旧模型。
    syncSycImageWorkflowBindings(
      store.workflowModelBindings,
      record.id,
      value.imageModel,
    );

    // “图片识别模型”保存后立即成为商品视觉识别的真实运行配置，避免
    // 页面显示已保存、后端却继续回退到 VISION_* 环境变量。
    if (record.enabled && value.visionModel) {
      store.workflowModelBindings.product.primary = {
        providerId: record.id,
        model: value.visionModel,
      };
      const qc = store.workflowModelBindings.qc.primary;
      if (!qc || qc.providerId === record.id)
        store.workflowModelBindings.qc.primary = {
          providerId: record.id,
          model: value.visionModel,
        };
    } else if (store.workflowModelBindings.product.primary?.providerId === record.id) {
      delete store.workflowModelBindings.product.primary;
    }

    if (connectionChanged) {
      record.lastTestStatus = "untested";
      record.lastTestAt = undefined;
      record.lastError = undefined;
      record.lastImageTestStatus = "untested";
      record.lastImageTestAt = undefined;
      record.lastImageTestError = undefined;
      record.lastTestLatencyMs = undefined;
      record.modelStatuses = {};
    }
    if (visionChanged) {
      record.lastVisionTestStatus = "untested";
      record.lastVisionTestAt = undefined;
      record.lastVisionTestError = undefined;
      record.lastVisionTestLatencyMs = undefined;
    }
    if (!record.enabled)
      for (const workflow of ["product", "tryon", "pose", "recolor", "qc", "research", "assistant", "correction", "prompt-optimize"] as const) {
        if (
          store.workflowModelBindings[workflow].primary?.providerId ===
          record.id
        )
          delete store.workflowModelBindings[workflow].primary;
        if (
          store.workflowModelBindings[workflow].fallback?.providerId ===
          record.id
        )
          delete store.workflowModelBindings[workflow].fallback;
      }
    return sycPublic(record);
  });
}

export async function deleteSycConfig() {
  const current = await getSycConfig();
  if (current.id === "syc-default") return false;
  return deleteApiProvider(current.id);
}

export async function getSycRuntime(draft?: {
  baseUrl?: string;
  apiKey?: string;
  imageModel?: string;
}) {
  const record = (await loadStore()).apiProviders.find(
    (item) => item.type === "syc-openai-compatible",
  );
  const baseUrl = normalizeSycBaseUrl(
    draft?.baseUrl || record?.baseUrl || SYC_DEFAULTS.baseUrl,
  );
  const apiKey =
    draft?.apiKey?.trim() ||
    (record?.encryptedApiKey ? await decryptRecord(record) : "");
  if (!apiKey) throw new Error("SYC 授权码 / API Key 尚未配置");
  return {
    id: record?.id || "syc-default",
    name: record?.name || SYC_DEFAULTS.name,
    type: "syc-openai-compatible" as const,
    baseUrl,
    apiKey,
    model:
      draft?.imageModel?.trim() ||
      record?.imageModel ||
      record?.defaultModel ||
      SYC_DEFAULTS.imageModel,
    source: "stored" as const,
    syc: {
      stream: record?.stream ?? SYC_DEFAULTS.stream,
      partialImages: record?.partialImages ?? SYC_DEFAULTS.partialImages,
      returnBase64: record?.returnBase64 ?? SYC_DEFAULTS.returnBase64,
      codexCliCompatible:
        record?.codexCliCompatible ?? SYC_DEFAULTS.codexCliCompatible,
      timeoutSeconds: record?.timeoutSeconds ?? SYC_DEFAULTS.timeoutSeconds,
    },
  };
}

export async function getSycVisionRuntime(draft?: {
  baseUrl?: string;
  apiKey?: string;
  visionModel?: string;
}) {
  const record = (await loadStore()).apiProviders.find(
    (item) => item.type === "syc-openai-compatible",
  );
  const baseUrl = normalizeSycBaseUrl(
    draft?.baseUrl || record?.baseUrl || SYC_DEFAULTS.baseUrl,
  );
  const apiKey =
    draft?.apiKey?.trim() ||
    (record?.encryptedApiKey ? await decryptRecord(record) : "");
  const model = draft?.visionModel?.trim() || record?.visionModel?.trim() || "";
  if (!baseUrl) throw new Error("视觉模型 Base URL 尚未配置");
  if (!apiKey) throw new Error("视觉模型 API Key 尚未配置");
  if (!model) throw new Error("图片识别模型名称尚未配置");
  return {
    id: record?.id || "syc-default",
    name: record?.name || SYC_DEFAULTS.name,
    type: "syc-openai-compatible" as const,
    baseUrl,
    apiKey,
    model,
    source: "stored" as const,
    syc: {
      stream: false,
      partialImages: 0,
      returnBase64: false,
      codexCliCompatible: record?.codexCliCompatible ?? false,
      timeoutSeconds: record?.timeoutSeconds ?? SYC_DEFAULTS.timeoutSeconds,
    },
  };
}

export async function getSycChatRuntime() {
  const record = (await loadStore()).apiProviders.find(
    (item) => item.type === "syc-openai-compatible",
  );
  if (!record?.enabled) throw new Error("请先启用 SYC 中转站配置");
  const apiKey = record.encryptedApiKey
    ? await decryptRecord(record)
    : "";
  if (!apiKey) throw new Error("SYC 授权码 / API Key 尚未配置");
  const model = record.chatModel?.trim();
  if (!model)
    throw new Error("请先在 SYC 中转站配置对话模型，用于产品图片识别");
  return {
    baseUrl: normalizeSycBaseUrl(record.baseUrl),
    apiKey,
    model,
    timeoutSeconds: record.timeoutSeconds ?? SYC_DEFAULTS.timeoutSeconds,
  };
}

export async function updateSycTestResult(
  kind: "connection" | "image" | "vision",
  status: SycTestStatus,
  error?: string,
  latencyMs?: number,
) {
  return mutate((store) => {
    const record = store.apiProviders.find(
      (item) => item.type === "syc-openai-compatible",
    );
    if (!record) throw new Error("请先保存 SYC 配置");
    const now = new Date().toISOString();
    if (kind === "connection") {
      record.lastTestStatus = status as ProviderTestStatus;
      record.lastTestAt = now;
      record.lastError = error;
      record.lastTestLatencyMs = latencyMs;
    } else if (kind === "image") {
      record.lastImageTestStatus = status;
      record.lastImageTestAt = now;
      record.lastImageTestError = error;
      const model = record.imageModel || record.defaultModel;
      if (model)
        record.modelStatuses = {
          ...record.modelStatuses,
          [model]: {
            status: status === "incomplete" ? "failed" : status,
            checkedAt: now,
            error,
            source: "image_test",
          },
        };
    } else {
      record.lastVisionTestStatus = status;
      record.lastVisionTestAt = now;
      record.lastVisionTestError = error;
      record.lastVisionTestLatencyMs = latencyMs;
    }
    record.updatedAt = now;
    return sycPublic(record);
  });
}
function validSelection(value: unknown): WorkflowModelSelection | undefined {
  if (!value || typeof value !== "object") return;
  const item = value as Partial<WorkflowModelSelection>;
  if (!item.providerId?.trim() || !item.model?.trim()) return;
  return { providerId: item.providerId.trim(), model: item.model.trim() };
}
function looksLikeImageGenerationModel(model: string) {
  return /(?:gpt[-_.]?image|seedream|flux|fashn|virtual[-_.]?try[-_.]?on|dall[-_.]?e|imagen|midjourney|stable[-_.]?diffusion)/i.test(
    model,
  );
}
function normalizedWorkflowBindings(store: SettingsStore) {
  const bindings = cleanBindings(store.workflowModelBindings);
  const productPrimary = validSelection(bindings.product.primary);

  // Migrate configurations created before product recognition had its own
  // vision-model slot. Those versions copied the image generation model into
  // the product workflow and would keep showing an error after upgrading.
  if (
    productPrimary &&
    looksLikeImageGenerationModel(productPrimary.model)
  )
    delete bindings.product.primary;

  return bindings;
}
export async function getWorkflowModelBindings() {
  return normalizedWorkflowBindings(await loadStore());
}
export async function saveWorkflowModelBindings(
  input: Partial<WorkflowModelBindings>,
) {
  return mutate((store) => {
    const providers = store.apiProviders.filter((item) => item.enabled);
    const providerIds = new Set(providers.map((item) => item.id));
    const next = cleanBindings(input);
    const workflows = [
      "product",
      "tryon",
      "pose",
      "recolor",
      "qc",
      "research",
      "assistant",
      "correction",
      "prompt-optimize",
    ] as const;
    for (const workflow of workflows) {
      for (const slot of ["primary", "fallback"] as const) {
        const selection = validSelection(next[workflow][slot]);
        if (!selection) {
          delete next[workflow][slot];
          continue;
        }
        if (!providerIds.has(selection.providerId))
          throw new Error(
            `${workflow} 的${slot === "primary" ? "主" : "备用"}提供商不存在或未启用`,
          );
        if (
          workflow === "product" &&
          slot === "primary" &&
          looksLikeImageGenerationModel(selection.model)
        )
          throw new Error(
            `产品识别模型“${selection.model}”是图片生成模型，请填写支持图片输入和文字输出的视觉理解模型 ID`,
          );
        // 能力校验：模型必须满足工作流所需能力，否则拒绝保存
        const provider = providers.find((item) => item.id === selection.providerId);
        if (provider) {
          const capabilities = inferCapabilities(provider.type, selection.model);
          const required = requiredCapabilitiesForModel(
            workflow,
            provider.type,
            selection.model,
          );
          if (required.length && !capabilitiesMatch(capabilities, required)) {
            const missing = missingCapabilities(capabilities, required)
              .map((capability) => CAPABILITY_LABELS[capability])
              .join("、");
            throw new Error(
              `模型“${selection.model}”缺少当前工作流所需能力：${missing}，不能用于${slot === "primary" ? "主" : "备用"}模型`,
            );
          }
        }
        next[workflow][slot] = selection;
      }
    }
    store.workflowModelBindings = next;
    return cleanBindings(next);
  });
}

export async function patchWorkflowModelBinding(
  workflow: ModelWorkflowType,
  slot: ModelSlot,
  input?: WorkflowModelSelection,
) {
  return mutate((store) => {
    const providers = store.apiProviders.filter((item) => item.enabled);
    const selection = validSelection(input);
    if (input && !selection) throw new Error("模型提供商和模型名称不能为空");
    if (selection) {
      const provider = providers.find((item) => item.id === selection.providerId);
      if (!provider)
        throw new Error(
          `${workflow} 的${slot === "primary" ? "主" : "备用"}提供商不存在或未启用`,
        );
      if (
        workflow === "product" &&
        slot === "primary" &&
        looksLikeImageGenerationModel(selection.model)
      )
        throw new Error(
          `产品识别模型“${selection.model}”是图片生成模型，请填写支持图片输入和文字输出的视觉理解模型 ID`,
        );
      const capabilities = inferCapabilities(provider.type, selection.model);
      const required = requiredCapabilitiesForModel(
        workflow,
        provider.type,
        selection.model,
      );
      if (required.length && !capabilitiesMatch(capabilities, required)) {
        const missing = missingCapabilities(capabilities, required)
          .map((capability) => CAPABILITY_LABELS[capability])
          .join("、");
        throw new Error(
          `模型“${selection.model}”缺少当前工作流所需能力：${missing}，不能用于${slot === "primary" ? "主" : "备用"}模型`,
        );
      }
    }
    const current = cleanBindings(store.workflowModelBindings);
    const next = patchWorkflowBinding(current, workflow, slot, selection);
    store.workflowModelBindings = next;
    return cleanBindings(next);
  });
}

export async function getProviderRuntime(
  id: string,
  model?: string,
): Promise<ProviderRuntimeConfig> {
  const record = (await loadStore()).apiProviders.find(
    (item) => item.id === id,
  );
  if (!record) throw new Error("绑定的 API 提供商不存在");
  if (!record.enabled) throw new Error(`API 提供商“${record.name}”未启用`);
  const selectedModel = model?.trim() || record.defaultModel;
  if (!selectedModel)
    throw new Error(`API 提供商“${record.name}”没有配置模型名称`);
  if (!record.baseUrl)
    throw new Error(`API 提供商“${record.name}”没有配置 Base URL`);
  if (!record.encryptedApiKey)
    throw new Error(`API 提供商“${record.name}”没有配置 API Key`);
  const apiKey = await decryptRecord(record);
  const keyError = mimoPayAsYouGoKeyError(record.baseUrl, apiKey);
  if (keyError) throw new Error(keyError);
  return {
    id: record.id,
    name: record.name,
    type: record.type,
    baseUrl: record.type === "syc-openai-compatible" ? normalizeSycBaseUrl(record.baseUrl) : record.baseUrl,
    apiKey,
    model: selectedModel,
    source: "stored",
    ...(record.type === "syc-openai-compatible"
      ? {
          syc: {
            stream: record.stream ?? false,
            partialImages: record.partialImages ?? 1,
            returnBase64: record.returnBase64 ?? true,
            codexCliCompatible: record.codexCliCompatible ?? false,
            timeoutSeconds: record.timeoutSeconds ?? 600,
          },
        }
      : {}),
  };
}

async function modelAccessForRuntime(runtime: ProviderRuntimeConfig) {
  if (runtime.source !== "stored") return undefined;
  const record = (await loadStore()).apiProviders.find(
    (item) => item.id === runtime.id,
  );
  const successAt = latestProviderSuccessAt(record);
  const stored = record?.modelStatuses?.[runtime.model];
  const rawNormalized = stored
    ? {
        ...stored,
        status: normalizeStoredProviderStatus(stored.status, stored.error),
      }
    : undefined;
  const normalized = isSupersededOverdueAccess(rawNormalized, successAt)
    ? undefined
    : rawNormalized;
  // 欠费/余额不足是账号级状态：同一账号任一模型最新触发欠费且晚于当前模型检查与最近成功时间时，同步拦阻同账号其他模型。
  const providerNotices = [
    {
      error: record?.lastImageTestError,
      at: record?.lastImageTestAt || "",
    },
    {
      error: record?.lastVisionTestError,
      at: record?.lastVisionTestAt || "",
    },
    {
      error: record?.lastError,
      at: record?.lastTestAt || "",
    },
  ].filter(
    (item): item is { error: string; at: string } =>
      Boolean(item.error) &&
      isOverdueBalanceError(item.error) &&
      (!successAt || item.at > successAt),
  );
  const latestOverdue = providerNotices.sort((a, b) =>
    b.at.localeCompare(a.at),
  )[0];
  if (
    latestOverdue &&
    (!normalized || latestOverdue.at >= normalized.checkedAt)
  ) {
    return {
      status: "rate_limited" as const,
      checkedAt: latestOverdue.at || normalized?.checkedAt || "",
      error: latestOverdue.error,
      source: "image_test" as const,
    };
  }
  return normalized;
}

async function assertKnownModelAccess(runtime: ProviderRuntimeConfig) {
  const access = await modelAccessForRuntime(runtime);
  if (access && blocksImageGeneration(access.status))
    throw new Error(
      modelAccessFailureMessage(runtime.name, runtime.model, access),
    );
  return access;
}

function environmentRuntime(
  workflow: GenerationWorkflow,
  mode: GenerationMode,
): ProviderRuntimeConfig {
  const choice = getModel(workflow, mode),
    type = choice.provider as ApiProviderType;
  const map: Record<string, { name: string; baseUrl: string; apiKey: string }> =
    {
      bfl: {
        name: "BFL",
        baseUrl: process.env.BFL_API_BASE_URL || "https://api.bfl.ai",
        apiKey: process.env.BFL_API_KEY || "",
      },
      fashn: {
        name: "FASHN",
        baseUrl: process.env.FASHN_API_BASE_URL || "https://api.fashn.ai/v1",
        apiKey: process.env.FASHN_API_KEY || "",
      },
      volcengine: {
        name: "火山方舟",
        baseUrl:
          process.env.VOLCENGINE_API_BASE_URL ||
          "https://ark.cn-beijing.volces.com/api/v3",
        apiKey:
          process.env.ARK_API_KEY ||
          process.env.VOLCENGINE_API_KEY ||
          "",
      },
      flux: {
        name: "FLUX",
        baseUrl: process.env.FLUX_API_BASE_URL || "",
        apiKey: process.env.FLUX_API_KEY || "",
      },
      custom: {
        name: "自定义图像 API",
        baseUrl: process.env.CUSTOM_IMAGE_API_ENDPOINT || "",
        apiKey: process.env.CUSTOM_IMAGE_API_KEY || "",
      },
    };
  const item = map[choice.provider];
  if (!item?.apiKey)
    throw new Error(`${item?.name || choice.provider} API Key 未配置`);
  if (!item.baseUrl) throw new Error(`${item.name} Base URL 未配置`);
  return {
    id: `environment:${choice.provider}`,
    name: item.name,
    type,
    baseUrl: item.baseUrl,
    apiKey: item.apiKey,
    model: choice.model,
    source: "environment",
  };
}

async function storedGenerationRuntime(
  workflow: GenerationWorkflow,
): Promise<ProviderRuntimeConfig | null> {
  const compatible = (await loadStore()).apiProviders
    .filter((record) => {
      if (
        !record.enabled ||
        !record.baseUrl?.trim() ||
        !record.encryptedApiKey ||
        !record.defaultModel?.trim()
      )
        return false;
      const capabilities = inferCapabilities(record.type, record.defaultModel);
      return capabilitiesMatch(
        capabilities,
        requiredCapabilitiesForModel(
          workflow,
          record.type,
          record.defaultModel,
        ),
      );
    })
    .sort((left, right) => {
      const tested = (record: ApiProviderSecretRecord) =>
        record.lastImageTestStatus === "success" ? 1 : 0;
      return (
        tested(right) - tested(left) ||
        Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
      );
    });
  const selected = compatible[0];
  return selected
    ? getProviderRuntime(selected.id, selected.defaultModel)
    : null;
}

export async function resolveWorkflowModel(
  workflow: GenerationWorkflow,
  mode: GenerationMode,
  slot: ModelSlot = "primary",
  allowKnownUnavailable = false,
) {
  await ensureHistoricalModelStatuses();
  const bindings = await getWorkflowModelBindings(),
    selection = bindings[workflow][slot];
  if (selection) {
    const runtime = await getProviderRuntime(
      selection.providerId,
      selection.model,
    );
    const capabilities = inferCapabilities(runtime.type, runtime.model);
    const required = requiredCapabilitiesForModel(
      workflow,
      runtime.type,
      runtime.model,
    );
    if (!capabilitiesMatch(capabilities, required)) {
      const missing = missingCapabilities(capabilities, required)
        .map((capability) => CAPABILITY_LABELS[capability])
        .join("、");
      throw new Error(
        `当前${workflow === "tryon" ? "服装换装" : workflow === "pose" ? "三种姿势" : "服装复色"}模型“${runtime.model}”缺少：${missing}。严格换装不能使用通用多图生图模型，请配置 BFL FLUX Virtual Try-On、FASHN Try-On 或名称明确包含 tryon / vto 的专用模型`,
      );
    }
    if (!allowKnownUnavailable) await assertKnownModelAccess(runtime);
    return runtime;
  }
  if (slot === "fallback")
    throw new Error(
      `${workflow === "tryon" ? "服装换装" : workflow === "pose" ? "三种姿势" : "服装复色"}尚未配置备用模型`,
    );
  // 用户已在页面保存并启用的 API 应直接参与生成。显式工作流
  // 绑定仍优先；只在未绑定时自动选择已通过图片测试、能力匹配的
  // 最新页面配置，环境变量作为最后兼容兜底。
  const stored = await storedGenerationRuntime(workflow);
  if (stored) {
    if (!allowKnownUnavailable) await assertKnownModelAccess(stored);
    return stored;
  }
  return environmentRuntime(workflow, mode);
}

export async function resolveProductAnalysisModel(slot: ModelSlot = "primary") {
  const selection = (await getWorkflowModelBindings()).product[slot];
  if (selection) {
    if (slot === "primary" && looksLikeImageGenerationModel(selection.model))
      throw new Error(
        `当前产品识别绑定了图片生成模型“${selection.model}”。产品识别需要支持图片输入和文字输出的视觉理解模型，请到工作流模型分配中修改模型 ID`,
      );
    return getProviderRuntime(selection.providerId, selection.model);
  }
  // 兼容旧版本：视觉模型已经在“视觉模型设置”中保存，但旧版本没有同步
  // product 工作流绑定时，直接使用加密存储里的视觉模型。
  const stored = await storedVisionRuntime();
  if (stored) return stored;
  // 环境变量仅作为最后兜底；页面保存配置永远优先。
  const vision = environmentVisionRuntime();
  if (vision) return vision;
  throw new Error(
    slot === "fallback"
      ? "产品识别尚未配置对话模型，请到“API与模型设置 → 工作流模型分配”中选择"
      : "产品识别尚未配置图片识别模型，请到“API与模型设置 → 工作流模型分配”中选择",
  );
}

async function storedVisionRuntime(): Promise<ProviderRuntimeConfig | null> {
  const record = (await loadStore()).apiProviders.find(
    (item) =>
      item.enabled &&
      item.visionModel?.trim() &&
      item.baseUrl?.trim() &&
      item.encryptedApiKey,
  );
  if (!record) return null;
  return getProviderRuntime(record.id, record.visionModel);
}

/** 服务器环境变量配置的视觉识别模型（用于产品识别 / QC 等看图工作流兜底）。 */
function environmentVisionRuntime(): ProviderRuntimeConfig | null {
  const baseUrl = process.env.VISION_API_BASE_URL?.trim();
  const apiKey = process.env.VISION_API_KEY?.trim();
  const model = process.env.VISION_MODEL?.trim();
  if (!baseUrl && !apiKey && !model) return null;
  if (!baseUrl || !apiKey || !model)
    throw new Error(
      "视觉识别环境变量不完整：请同时配置 VISION_API_BASE_URL、VISION_API_KEY、VISION_MODEL",
    );
  return {
    id: "environment:vision",
    name: "视觉识别模型（环境变量）",
    type: "openai-compatible",
    baseUrl,
    apiKey,
    model,
    source: "environment",
  };
}

/**
 * QC 质量检查视觉模型。独立槽位，可单独更换；未配置时回退到产品视觉识别模型。
 */
export async function resolveQcModel(slot: ModelSlot = "primary") {
  const bindings = await getWorkflowModelBindings();
  const selection = bindings.qc[slot];
  if (selection) return getProviderRuntime(selection.providerId, selection.model);
  if (slot === "fallback")
    throw new Error("QC质量检查尚未配置备用视觉模型，请到“API与模型设置 → 工作流模型分配”中选择");
  // 回退到产品视觉识别模型，保证老配置开箱即用
  return resolveProductAnalysisModel("primary");
}

export async function resolveTextModel(workflow: "research" | "assistant", slot: ModelSlot = "primary") {
  const selection = (await getWorkflowModelBindings())[workflow][slot];
  if (selection) return getProviderRuntime(selection.providerId, selection.model);
  throw new Error(
    slot === "fallback"
      ? `${workflow === "research" ? "爆款研究" : "工作台AI助手"}尚未配置备用文本模型`
      : `${workflow === "research" ? "爆款研究" : "工作台AI助手"}尚未配置文本模型，请到“API与模型设置 → 工作流模型分配”中选择`,
  );
}

/** 咒语矫正模型：把用户口语化的修改要求改写成严格按方向的精确修改指令。 */
export async function resolveCorrectionModel(slot: ModelSlot = "primary") {
  const selection = (await getWorkflowModelBindings()).correction[slot];
  if (selection) return getProviderRuntime(selection.providerId, selection.model);
  if(slot==="primary"){
    // 兼容旧设置：用户已在 Provider 中配置对话模型，但旧版没有保存独立的
    // correction 绑定时，直接复用该文本模型，避免咒语功能看似已配置却不可用。
    const provider=(await loadStore()).apiProviders.find(item=>item.enabled&&item.chatModel?.trim()&&item.baseUrl&&item.encryptedApiKey);
    if(provider)return getProviderRuntime(provider.id,provider.chatModel);
  }
  throw new Error(
    slot === "fallback"
      ? "咒语矫正尚未配置备用文本模型，请到“API与模型设置 → 工作流模型分配”中选择"
      : "咒语矫正尚未配置文本模型，请到“API与模型设置 → 工作流模型分配”中选择 DeepSeek 等文本模型",
  );
}

/** Prompt 优化模型：把简单中文咒语整理成结构化高质量 Prompt，再交给图片模型执行。 */
export async function resolvePromptOptimizeModel(slot: ModelSlot = "primary") {
  const selection = (await getWorkflowModelBindings())["prompt-optimize"][slot];
  if (selection) return getProviderRuntime(selection.providerId, selection.model);
  throw new Error(
    slot === "fallback"
      ? "Prompt优化尚未配置备用文本模型，请到“API与模型设置 → 工作流模型分配”中选择"
      : "Prompt优化尚未配置文本模型，请到“API与模型设置 → 工作流模型分配”中选择 DeepSeek 等文本模型",
  );
}

async function runtimeSummary(
  workflow: ModelWorkflowType,
  slot: ModelSlot,
): Promise<WorkflowRuntimeModel> {
  try {
    const bindings = await getWorkflowModelBindings(),
      selection = bindings[workflow][slot];
    if (slot === "fallback" && !selection)
      return {
        slot,
        configured: false,
        providerName: "未配置",
        providerType: "",
        model: "",
        source: "none",
        accessStatus: "untested",
        usable: false,
      };
    const runtime =
      workflow === "product"
        ? await resolveProductAnalysisModel(slot)
        : workflow === "qc"
          ? await resolveQcModel(slot)
          : workflow === "correction"
            ? await resolveCorrectionModel(slot)
            : workflow === "prompt-optimize"
              ? await resolvePromptOptimizeModel(slot)
              : workflow === "research" || workflow === "assistant"
                ? await resolveTextModel(workflow, slot)
                : await resolveWorkflowModel(workflow, "standard", slot, true);
    const access = await modelAccessForRuntime(runtime);
    return {
      slot,
      configured: true,
      providerId: runtime.id,
      providerName: runtime.name,
      providerType: runtime.type,
      model: runtime.model,
      source: runtime.source,
      accessStatus: access?.status || "untested",
      accessCheckedAt: access?.checkedAt,
      accessError: access?.error,
      usable: !access || !blocksImageGeneration(access.status),
    };
  } catch (error) {
    return {
      slot,
      configured: false,
      providerName: "未配置",
      providerType: "",
      model: "",
      source: "none",
      error: error instanceof Error ? error.message : "模型配置不可用",
      accessStatus: "failed",
      accessError: error instanceof Error ? error.message : "模型配置不可用",
      usable: false,
    };
  }
}
export async function getWorkflowRuntimeSummary(): Promise<WorkflowRuntimeSummary> {
  await ensureHistoricalModelStatuses();
  const entries = await Promise.all(
    (["product", "tryon", "pose", "recolor", "qc", "research", "assistant", "correction", "prompt-optimize"] as const).map(
      async (workflow) =>
        [
          workflow,
          {
            primary: await runtimeSummary(workflow, "primary"),
            fallback: await runtimeSummary(workflow, "fallback"),
          },
        ] as const,
    ),
  );
  return Object.fromEntries(entries) as WorkflowRuntimeSummary;
}
