"use client";

import { useState } from "react";
import type {
  ApiProviderPublic,
  ApiProviderType,
  SycConfigPublic,
} from "@/lib/ai/provider-settings-types";
import { inferCapabilities, isMimo26Model } from "@/lib/model-capability-utils";
import { MIMO_API_ORIGIN, mimoPayAsYouGoKeyError } from "@/lib/ai/provider-contracts";
import SycSettingsDialog from "./SycSettingsDialog";

type FormState = {
  name: string;
  type: ApiProviderType;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  enabled: boolean;
  notes: string;
};
type EnvironmentStatus = {
  bfl: boolean;
  fashn: boolean;
  volcengine: boolean;
  flux: boolean;
  custom: boolean;
};
type CatalogItem = {
  id: keyof EnvironmentStatus | "generic" | "deepseek" | "xiaomi" | "gemini" | "dashscope";
  label: string;
  types: ApiProviderType[];
  newType: ApiProviderType;
  model: string;
  defaultModel: string;
  baseUrl: string;
  description: string;
};
type DialogType = "provider" | "syc" | null;

const emptyForm: FormState = {
  name: "",
  type: "openai-compatible",
  baseUrl: "",
  apiKey: "",
  defaultModel: "",
  enabled: true,
  notes: "",
};
const TYPE_LABEL: Record<ApiProviderType, string> = {
  "openai-compatible": "OpenAI兼容中转站",
  "syc-openai-compatible": "SYC 中转站",
  fashn: "FASHN",
  bfl: "BFL / FLUX",
  volcengine: "火山方舟",
  gemini: "Google Gemini (Nano Banana)",
  dashscope: "阿里云百炼 (千问)",
  flux: "FLUX兼容接口",
  custom: "自定义兼容接口",
  deepseek: "DeepSeek 文本模型",
};
const MIMO_BASE_URL = `${MIMO_API_ORIGIN}/v1`;
const LEGACY_MIMO_BASE_URL = "https://api.xiaomi.com/v1";
const MIMO_DEFAULT_MODEL = "mimo-v2.6-flash";
const TEST_STATUS_LABEL = {
  success: "成功",
  failed: "测试失败",
  auth_failed: "认证失败",
  rate_limited: "限流或额度不足",
  model_not_found: "模型不可用",
  incomplete: "配置不完整",
  untested: "未测试",
};
const PROVIDER_FORM_META: Record<
  Exclude<ApiProviderType, "syc-openai-compatible">,
  {
    baseUrlLabel: string;
    baseUrlPlaceholder: string;
    keyLabel: string;
    keyPlaceholder: string;
    modelLabel: string;
    modelPlaceholder: string;
    defaultBaseUrl: string;
    defaultModel: string;
    help: string;
  }
> = {
  "openai-compatible": {
    baseUrlLabel: "API 根地址或图片编辑端点",
    baseUrlPlaceholder: "https://api.example.com/v1 或 …/v1/images/edits",
    keyLabel: "API Key / 访问令牌",
    keyPlaceholder: "sk-… 或平台签发的访问令牌",
    modelLabel: "图片模型 ID",
    modelPlaceholder: "例如：gpt-image-1.5",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-image-1.5",
    help: "适合 OpenAI 官方及兼容中转站。多图换装、姿势和复色建议填写支持图片编辑的根地址，或完整 /images/edits 端点。",
  },
  volcengine: {
    baseUrlLabel: "方舟 API Base URL",
    baseUrlPlaceholder: "https://ark.cn-beijing.volces.com/api/v3",
    keyLabel: "方舟 API Key",
    keyPlaceholder: "在火山方舟控制台创建的 API Key",
    modelLabel: "模型 ID / 推理接入点 ID",
    modelPlaceholder: "doubao-seedream-5-0-pro-260628 或 ep-…",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-seedream-5-0-pro-260628",
    help: "适合火山方舟 Seedream 5.0 Pro。无输入图时执行文生图；有输入图时用于换装、姿势和复色多图编辑。模型栏也可填写控制台创建的推理接入点 ID（ep-…）。",
  },
  gemini: {
    baseUrlLabel: "Gemini API Base URL",
    baseUrlPlaceholder: "https://generativelanguage.googleapis.com/v1beta",
    keyLabel: "Gemini API Key",
    keyPlaceholder: "在 Google AI Studio 创建的 AIza… 密钥",
    modelLabel: "Nano Banana 模型 ID",
    modelPlaceholder: "gemini-nano-banana-2.1 或 gemini-3-pro-image",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-nano-banana-2.1",
    help: "适合 Google Gemini Nano Banana 2.1（gemini-nano-banana-2.1）及 Nano Banana Pro（gemini-3-pro-image）。支持最多 14 张参考图融合、1K/2K/4K 输出，走 Interactions API 单次提交。",
  },
  dashscope: {
    baseUrlLabel: "阿里云百炼 API Base URL",
    baseUrlPlaceholder: "https://dashscope.aliyuncs.com/api/v1",
    keyLabel: "阿里云百炼 API Key",
    keyPlaceholder: "sk-…（百炼控制台签发的 DASHSCOPE_API_KEY）",
    modelLabel: "千问图像模型 ID",
    modelPlaceholder: "qwen-image-2.1-turbo 或 qwen-image-3.0",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/api/v1",
    defaultModel: "qwen-image-2.1-turbo",
    help: "适合阿里云百炼千问图像编辑模型（推荐 qwen-image-2.1-turbo，约 ¥0.10/张，支持最多 10 张参考图融合；也可切换 qwen-image-3.0 / qwen-image-3.0-pro）。国内直连稳定且默认关闭水印。",
  },
  bfl: {
    baseUrlLabel: "BFL API Base URL",
    baseUrlPlaceholder: "https://api.bfl.ai",
    keyLabel: "BFL API Key（x-key）",
    keyPlaceholder: "BFL 控制台签发的 API Key",
    modelLabel: "能力名称",
    modelPlaceholder: "FLUX Virtual Try-On",
    defaultBaseUrl: "https://api.bfl.ai",
    defaultModel: "FLUX Virtual Try-On",
    help: "适合 BFL FLUX Virtual Try-On。这里只填写 API 根地址，工作台会自动调用换装提交与结果查询接口。",
  },
  fashn: {
    baseUrlLabel: "FASHN API Base URL",
    baseUrlPlaceholder: "https://api.fashn.ai/v1",
    keyLabel: "FASHN API Key",
    keyPlaceholder: "FASHN 控制台签发的 API Key",
    modelLabel: "model_name",
    modelPlaceholder: "tryon-max",
    defaultBaseUrl: "https://api.fashn.ai/v1",
    defaultModel: "tryon-max",
    help: "FASHN 专用服装模型。服装换装调用这里填写的试衣模型（默认 tryon-max；也可填 tryon-v1.6，每张 1 积分但清晰度较低）；三种姿势把服装直接穿到每张姿势参考图上（姿势和景别完全跟随参考图）；服装复色自动改用 FASHN Edit。工作台使用 /run 提交任务并通过 /status 查询结果。",
  },
  flux: {
    baseUrlLabel: "FLUX 兼容 API 根地址",
    baseUrlPlaceholder: "https://你的服务域名/v1",
    keyLabel: "API Key / Bearer Token",
    keyPlaceholder: "服务商签发的访问令牌",
    modelLabel: "FLUX 模型 ID",
    modelPlaceholder: "填写服务商提供的模型名称",
    defaultBaseUrl: "",
    defaultModel: "",
    help: "适合提供 OpenAI 风格 /images/generations 的 FLUX 服务。Base URL 填到版本根路径，不要重复填写端点。",
  },
  custom: {
    baseUrlLabel: "自定义图片 API 根地址或完整端点",
    baseUrlPlaceholder: "https://你的服务域名/v1",
    keyLabel: "API Key / 访问令牌",
    keyPlaceholder: "服务商要求的 Bearer Token",
    modelLabel: "模型名称 / 接入点 ID",
    modelPlaceholder: "填写服务商文档中的 model 值",
    defaultBaseUrl: "",
    defaultModel: "",
    help: "当前自定义接口按 OpenAI 兼容格式调用；如果服务商的请求字段或鉴权方式不是 Bearer Token，请选择其专用提供商类型。",
  },
  deepseek: {
    baseUrlLabel: "DeepSeek API Base URL",
    baseUrlPlaceholder: "https://api.deepseek.com",
    keyLabel: "DeepSeek API Key",
    keyPlaceholder: "sk-…",
    modelLabel: "文本模型 ID",
    modelPlaceholder: "例如：deepseek-v4-flash、deepseek-v4-pro",
    defaultBaseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-v4-flash",
    help: "DeepSeek 只用于文本理解与推理（Prompt优化、咒语改写、商品规则整理、负面约束生成、QC报告总结、爆款研究），不作为图片生成或图片编辑模型。",
  },
};

const MIMO_FORM_META = {
  baseUrlLabel: "MiMo API 根地址",
  baseUrlPlaceholder: MIMO_BASE_URL,
  keyLabel: "MiMo 按量付费 API Key",
  keyPlaceholder: "小米 MiMo 开放平台签发的 sk-…",
  modelLabel: "视觉模型 ID",
  modelPlaceholder: MIMO_DEFAULT_MODEL,
  help: "填写按量付费 API Key。MiMo 可用于商品识别和 QC 质量检查。",
};
const CATALOG: CatalogItem[] = [
  {
    id: "bfl",
    label: "BFL API",
    types: ["bfl"],
    newType: "bfl",
    model: "FLUX Virtual Try-On",
    defaultModel: "FLUX Virtual Try-On",
    baseUrl: "https://api.bfl.ai",
    description: "用于快速和标准服装换装",
  },
  {
    id: "fashn",
    label: "FASHN API",
    types: ["fashn"],
    newType: "fashn",
    model: "FASHN Try-On Max",
    defaultModel: "tryon-max",
    baseUrl: "https://api.fashn.ai/v1",
    description: "服装换装与三种姿势用 Try-On Max（三姿势直接穿到姿势参考图上）；服装复色用 FASHN Edit",
  },
  {
    id: "volcengine",
    label: "火山方舟 API",
    types: ["volcengine"],
    newType: "volcengine",
    model: "Seedream",
    defaultModel: "doubao-seedream-5-0-pro-260628",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    description: "支持文生图，以及换装、姿势和复色多图编辑",
  },
  {
    id: "gemini",
    label: "香蕉 Nano Banana API",
    types: ["gemini"],
    newType: "gemini",
    model: "Nano Banana 2.1",
    defaultModel: "gemini-nano-banana-2.1",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    description: "Google Gemini Nano Banana 2.1 多图参考换装、三姿势与复色",
  },
  {
    id: "dashscope",
    label: "千问 Qwen 图像 API",
    types: ["dashscope"],
    newType: "dashscope",
    model: "Qwen 2.1 Turbo",
    defaultModel: "qwen-image-2.1-turbo",
    baseUrl: "https://dashscope.aliyuncs.com/api/v1",
    description: "阿里云百炼千问图像编辑（高性价比批量复色与多图换装，国内直连）",
  },
  {
    id: "flux",
    label: "FLUX.2 API",
    types: ["flux"],
    newType: "flux",
    model: "Klein / Pro",
    defaultModel: "",
    baseUrl: "",
    description: "用于快速姿势和高质量编辑",
  },
  {
    id: "custom",
    label: "SYC 中转站 API",
    types: ["syc-openai-compatible"],
    newType: "syc-openai-compatible",
    model: "gpt-image-2",
    defaultModel: "gpt-image-2",
    baseUrl: "https://ai.sycagent.top/v1",
    description: "OpenAI 兼容图片生成与图片编辑",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    types: ["deepseek"],
    newType: "deepseek",
    model: "deepseek-v4-flash",
    defaultModel: "deepseek-v4-flash",
    baseUrl: "https://api.deepseek.com",
    description: "文本理解与推理：Prompt优化、咒语改写、QC总结、爆款研究",
  },
  {
    id: "xiaomi",
    label: "小米模型",
    types: ["openai-compatible"],
    newType: "openai-compatible",
    model: "MiMo 2.6",
    defaultModel: MIMO_DEFAULT_MODEL,
    baseUrl: MIMO_BASE_URL,
    description: "图片理解与文本分析 · 按量付费",
  },
];
const GENERIC_CATALOG: CatalogItem = {
  id: "generic",
  label: "自定义 API 提供商",
  types: ["openai-compatible", "custom"],
  newType: "openai-compatible",
  model: "自定义图片模型",
  defaultModel: "",
  baseUrl: "",
  description: "添加任意 OpenAI 兼容中转站或自定义图片接口",
};

function matchesCatalog(provider: ApiProviderPublic, catalog: CatalogItem) {
  if (!catalog.types.includes(provider.type)) return false;
  if (catalog.id !== "xiaomi") return true;
  const baseUrl = provider.baseUrl.replace(/\/$/, "");
  return baseUrl === MIMO_BASE_URL || baseUrl === LEGACY_MIMO_BASE_URL;
}
const ALL_CATALOG = [...CATALOG, GENERIC_CATALOG];

async function requestJson(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.error || "操作失败");
  return data;
}

export default function ProviderSettingsManager({
  initialProviders,
  initialSyc,
  environmentStatus,
}: {
  initialProviders: ApiProviderPublic[];
  initialSyc: SycConfigPublic;
  environmentStatus: EnvironmentStatus;
}) {
  const [providers, setProviders] = useState(initialProviders),
    [syc, setSyc] = useState(initialSyc),
    [form, setForm] = useState<FormState>(emptyForm),
    [editingId, setEditingId] = useState<string>(),
    [activeCatalogId, setActiveCatalogId] =
      useState<CatalogItem["id"]>("custom"),
    [dialog, setDialog] = useState<DialogType>(null),
    [busy, setBusy] = useState(""),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [testImage, setTestImage] = useState(""),
    [providerModels, setProviderModels] = useState<string[]>([]);
  const activeCatalog =
    ALL_CATALOG.find((item) => item.id === activeCatalogId) || GENERIC_CATALOG;
  const catalogProviders = providers.filter((provider) =>
    matchesCatalog(provider, activeCatalog),
  );
  const editingProvider = providers.find(
    (provider) => provider.id === editingId,
  );
  const isMimoForm = activeCatalog.id === "xiaomi" && form.type === "openai-compatible";
  const mimoKeyError = mimoPayAsYouGoKeyError(form.baseUrl, form.apiKey || editingProvider?.apiKeyMasked);
  const editingMimoModel = Boolean(editingProvider && isMimo26Model(editingProvider.defaultModel));
  const editingProviderSupportsVision = Boolean(
    editingProvider &&
      inferCapabilities(
        editingProvider.type,
        editingProvider.visionModel || editingProvider.defaultModel,
      ).includes("vision"),
  );
  const activeEnvironmentConfigured =
    activeCatalog.id === "generic" ||
    activeCatalog.id === "deepseek" ||
    activeCatalog.id === "xiaomi" ||
    activeCatalog.id === "gemini" ||
    activeCatalog.id === "dashscope"
      ? false
      : environmentStatus[activeCatalog.id];
  const activePageConfigured = catalogProviders.some(
    (provider) => provider.enabled && provider.hasApiKey,
  );
  const environmentConfigured = (id: CatalogItem["id"]) =>
    id === "generic" ||
    id === "deepseek" ||
    id === "xiaomi" ||
    id === "gemini" ||
    id === "dashscope"
      ? false
      : environmentStatus[id];

  function clearFeedback() {
    setMessage("");
    setError("");
  }
  function formForCatalog(item: CatalogItem): FormState {
    return {
      name: item.label,
      type: item.newType,
      baseUrl: item.baseUrl,
      apiKey: "",
      defaultModel: item.defaultModel,
      enabled: true,
      notes: "",
    };
  }
  function changeProviderType(
    type: Exclude<ApiProviderType, "syc-openai-compatible">,
  ) {
    const previous =
        PROVIDER_FORM_META[
          form.type as Exclude<ApiProviderType, "syc-openai-compatible">
        ],
      next = PROVIDER_FORM_META[type];
    setForm((current) => ({
      ...current,
      type,
      baseUrl:
        !current.baseUrl || current.baseUrl === previous?.defaultBaseUrl
          ? next.defaultBaseUrl
          : current.baseUrl,
      defaultModel:
        !current.defaultModel || current.defaultModel === previous?.defaultModel
          ? next.defaultModel
          : current.defaultModel,
    }));
  }
  function startNew(item = activeCatalog) {
    setEditingId(undefined);
    setForm(formForCatalog(item));
    setProviderModels([]);
    setTestImage("");
    clearFeedback();
  }
  function edit(provider: ApiProviderPublic) {
    setEditingId(provider.id);
    setForm({
      name: provider.name,
      type: provider.type,
      baseUrl: provider.baseUrl,
      apiKey: "",
      defaultModel: provider.defaultModel,
      enabled: provider.enabled,
      notes: provider.notes || "",
    });
    setProviderModels([]);
    setTestImage("");
    clearFeedback();
  }
  function openProvider(item: CatalogItem) {
    setActiveCatalogId(item.id);
    if (item.id === "custom") {
      clearFeedback();
      setDialog("syc");
      return;
    }
    const first = providers.find((provider) =>
      matchesCatalog(provider, item),
    );
    if (first) edit(first);
    else startNew(item);
    setDialog("provider");
  }
  function openGeneric(createNew = false) {
    setActiveCatalogId("generic");
    const first = providers.find((provider) =>
      GENERIC_CATALOG.types.includes(provider.type),
    );
    if (first && !createNew) edit(first);
    else startNew(GENERIC_CATALOG);
    setDialog("provider");
  }
  function closeDialog() {
    if (busy) return;
    setDialog(null);
    clearFeedback();
  }
  async function reload() {
    const [providerData, sycData] = await Promise.all([
      requestJson("/api/settings/providers"),
      requestJson("/api/settings/syc"),
    ]);
    setProviders(providerData);
    setSyc(sycData);
    return providerData as ApiProviderPublic[];
  }
  async function submit() {
    const wasEditing = Boolean(editingId);
    setBusy("save");
    clearFeedback();
    try {
      const body = {
        ...form,
        ...(editingId && !form.apiKey ? { apiKey: undefined } : {}),
      };
      await requestJson(
        editingId
          ? `/api/settings/providers/${editingId}`
          : "/api/settings/providers",
        { method: editingId ? "PUT" : "POST", body: JSON.stringify(body) },
      );
      await reload();
      window.dispatchEvent(new Event("workbench:model-settings-changed"));
      setDialog(null);
      setEditingId(undefined);
      setForm(emptyForm);
      setMessage(wasEditing ? "API配置已更新" : "API配置已新增");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy("");
    }
  }
  async function remove(provider: ApiProviderPublic) {
    if (!confirm(`确认删除“${provider.name}”？相关工作流绑定会同时清除。`))
      return;
    setBusy(provider.id);
    clearFeedback();
    try {
      await requestJson(`/api/settings/providers/${provider.id}`, {
        method: "DELETE",
      });
      await reload();
      window.dispatchEvent(new Event("workbench:model-settings-changed"));
      setDialog(null);
      setEditingId(undefined);
      setMessage("API配置已删除");
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    } finally {
      setBusy("");
    }
  }
  async function test(
    provider: ApiProviderPublic,
    mode: "connection" | "image" | "vision",
  ) {
    if (
      mode === "image" &&
      !confirm(
        `图片能力测试会真实调用“${provider.name}”并可能产生费用，确认继续？`,
      )
    )
      return;
    setBusy(`${provider.id}:${mode}`);
    clearFeedback();
    try {
      const data = await requestJson(
        `/api/settings/providers/${provider.id}/test`,
        {
          method: "POST",
          body: JSON.stringify({
            mode,
            ...(mode === "vision"
              ? { model: provider.visionModel || provider.defaultModel }
              : {}),
          }),
        },
      );
      const next = await reload();
      const refreshed = next.find((item) => item.id === provider.id);
      if (refreshed) {
        setEditingId(refreshed.id);
        setForm({
          name: refreshed.name,
          type: refreshed.type,
          baseUrl: refreshed.baseUrl,
          apiKey: "",
          defaultModel: refreshed.defaultModel,
          enabled: refreshed.enabled,
          notes: refreshed.notes || "",
        });
      }
      if (data.imageUrl) setTestImage(data.imageUrl);
      setMessage(data.message);
      window.dispatchEvent(new Event("workbench:model-status-changed"));
      window.dispatchEvent(new Event("workbench:model-settings-changed"));
    } catch (e) {
      await reload();
      window.dispatchEvent(new Event("workbench:model-status-changed"));
      window.dispatchEvent(new Event("workbench:model-settings-changed"));
      setError(e instanceof Error ? e.message : "测试失败");
    } finally {
      setBusy("");
    }
  }
  async function fetchModels() {
    if (!editingProvider) return;
    setBusy("models");
    clearFeedback();
    try {
      const data = await requestJson(`/api/settings/providers/${editingProvider.id}/models`);
      setProviderModels(Array.isArray(data.models) ? data.models : []);
      if (!data.models?.length) {
        setError("该提供商没有返回模型列表，请手动填写模型 ID");
      } else {
        setMessage(`已获取 ${data.models.length} 个真实模型，可从列表选择`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "获取模型列表失败");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="settings-stack">
      {(error || message) && !dialog && (
        <div className={error ? "error" : "notice"}>{error || message}</div>
      )}
      <section className="card settings-hub">
        <div className="panel-head">
          <div>
            <h2>API提供商</h2>
            <small>点击卡片查看、添加或修改里面的配置</small>
          </div>
          <div className="panel-actions">
            <button className="primary" onClick={() => openGeneric(true)}>
              ＋ 新增 API
            </button>
          </div>
        </div>
        <div className="settings-provider-grid">
          {CATALOG.map((item) => {
            const saved = providers.filter((provider) =>
              matchesCatalog(provider, item),
            );
            const configured =
              item.id === "custom"
                ? syc.apiKeyConfigured
                : environmentConfigured(item.id) ||
                  saved.some(
                    (provider) => provider.enabled && provider.hasApiKey,
                  );
            const failed = saved.some(
              (provider) =>
                provider.lastTestStatus !== "untested" &&
                provider.lastTestStatus !== "success",
            );
            const worstStatus = saved
              .map((provider) => provider.lastTestStatus)
              .find((status) => status !== "untested" && status !== "success");
            const sycLabel = !syc.apiKeyConfigured
              ? "未配置"
              : !syc.imageModel
                ? "配置不完整"
                : syc.lastImageTestStatus === "success"
                  ? "可用"
                  : syc.lastTestStatus === "failed" ||
                      syc.lastImageTestStatus === "failed"
                    ? "测试失败"
                    : syc.lastTestStatus === "success"
                      ? "基础连接成功"
                      : "已配置";
            const cardFailed =
              item.id === "custom" ? sycLabel === "测试失败" : failed;
            return (
              <button
                type="button"
                className="settings-provider-tile"
                key={item.id}
                onClick={() => openProvider(item)}
              >
                <span className="settings-provider-tile-head">
                  <b>{item.label}</b>
                  <span
                    className={`badge ${cardFailed ? "failed" : configured ? "success" : "failed"}`}
                  >
                    {item.id === "custom"
                      ? sycLabel
                      : configured
                        ? "已配置"
                        : "未配置"}
                  </span>
                </span>
                <strong>
                  {item.id === "custom" ? syc.imageModel : item.model}
                </strong>
                <small>{item.description}</small>
                <span className="settings-provider-tile-foot">
                  <span>
                    {item.id === "custom"
                      ? syc.lastImageTestAt || syc.lastTestAt
                        ? `最近测试 ${new Date(syc.lastImageTestAt || syc.lastTestAt!).toLocaleDateString("zh-CN")}`
                        : "点击开始配置"
                      : saved.length
                        ? `${saved.length} 个页面配置`
                        : environmentConfigured(item.id)
                          ? "环境变量配置"
                          : "点击开始配置"}
                  </span>
                  <span className={cardFailed ? "danger-text" : ""}>
                    {item.id === "custom"
                      ? cardFailed
                        ? (
                            syc.lastImageTestError ||
                            syc.lastError ||
                            "测试失败"
                          ).slice(0, 22)
                        : "查看配置 →"
                      : worstStatus
                        ? TEST_STATUS_LABEL[worstStatus] +
                          (saved.find((provider) => provider.lastTestStatus === worstStatus)?.lastError
                            ? " · " +
                              saved
                                .find((provider) => provider.lastTestStatus === worstStatus)!
                                .lastError!.slice(0, 14)
                            : "")
                        : "查看配置 →"}
                  </span>
                </span>
              </button>
            );
          })}
          <button
            type="button"
            className="settings-provider-tile"
            onClick={() => openGeneric(false)}
          >
            <span className="settings-provider-tile-head">
              <b>自定义 API</b>
              <span
                className={`badge ${providers.some((provider) => GENERIC_CATALOG.types.includes(provider.type) && provider.enabled && provider.hasApiKey) ? "success" : ""}`}
              >
                {
                  providers.filter((provider) =>
                    GENERIC_CATALOG.types.includes(provider.type),
                  ).length
                }{" "}
                个配置
              </span>
            </span>
            <strong>添加任意图片模型</strong>
            <small>填写 Base URL、API Key 和模型名称，支持多个配置</small>
            <span className="settings-provider-tile-foot">
              <span>OpenAI 兼容 / 自定义接口</span>
              <span>管理配置 →</span>
            </span>
          </button>
        </div>
        <div className="notice settings-security-note">
          API Key 只发送到本机服务器并加密保存，页面仅显示掩码，不会写入
          LocalStorage。环境变量配置仍可在 <code>.env.local</code> 中使用。
        </div>
      </section>

      {dialog === "syc" && (
        <SycSettingsDialog
          config={syc}
          onClose={closeDialog}
          onChanged={async (next) => {
            if (!next) {
              await reload();
              return;
            }
            // PUT 返回值就是服务端已经持久化的权威配置。先采用它，避免紧随
            // 保存后的额外 GET 把弹窗瞬间还原成旧模型。
            setSyc(next);
            setProviders(await requestJson("/api/settings/providers"));
            window.dispatchEvent(new Event("workbench:model-settings-changed"));
          }}
        />
      )}

      {dialog === "provider" && (
        <div
          className="settings-dialog-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeDialog();
          }}
        >
          <section
            className="settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`${activeCatalog.label}配置`}
          >
            <header className="settings-dialog-head">
              <div>
                <small>API PROVIDER</small>
                <h2>{activeCatalog.label}</h2>
                <p>{activeCatalog.description}</p>
              </div>
              <button
                className="settings-dialog-close"
                aria-label="关闭配置"
                onClick={closeDialog}
              >
                ×
              </button>
            </header>
            <div className="settings-dialog-status">
              {activeCatalog.id !== "generic" && (
                <span
                  className={`badge ${activeEnvironmentConfigured || activePageConfigured ? "success" : "failed"}`}
                >
                  {activePageConfigured
                    ? "页面配置：已生效"
                    : `环境变量：${activeEnvironmentConfigured ? "已配置" : "未配置"}`}
                </span>
              )}
              <span className="badge">
                {catalogProviders.length} 个页面配置
              </span>
              <span>{activeCatalog.model}</span>
            </div>
            {catalogProviders.length > 0 && (
              <div className="settings-config-tabs">
                {catalogProviders.map((provider) => (
                  <button
                    type="button"
                    className={editingId === provider.id ? "active" : ""}
                    key={provider.id}
                    onClick={() => edit(provider)}
                  >
                    <b>{provider.name}</b>
                    <small>
                      {provider.enabled ? "已启用" : "已停用"} ·{" "}
                      {provider.lastTestStatus === "success"
                        ? "测试成功"
                        : TEST_STATUS_LABEL[provider.lastTestStatus]}
                    </small>
                  </button>
                ))}
                <button
                  type="button"
                  className={!editingId ? "active add" : ""}
                  onClick={() => startNew(activeCatalog)}
                >
                  ＋ 新增配置
                </button>
              </div>
            )}
            <div className="settings-dialog-body">
              {(error || message) && (
                <div className={error ? "error" : "notice"}>
                  {error || message}
                </div>
              )}
              <div className="settings-form-heading">
                <div>
                  <h3>{editingId ? "编辑页面配置" : "新增页面配置"}</h3>
                  <small>
                    {editingProvider?.apiKeyMasked ||
                      "完整 API Key 不会返回网页"}
                  </small>
                </div>
                {!catalogProviders.length && activeEnvironmentConfigured && (
                  <span className="badge success">现有环境配置可继续使用</span>
                )}
              </div>
              <div className="provider-form form-grid">
                <label className="field">
                  配置名称
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="例如：我的中转站1"
                  />
                </label>
                <label className="field">
                  提供商类型
                  <select
                    value={form.type}
                    onChange={(e) =>
                      changeProviderType(
                        e.target.value as Exclude<
                          ApiProviderType,
                          "syc-openai-compatible"
                        >,
                      )
                    }
                  >
                    {Object.entries(TYPE_LABEL)
                      .filter(([value]) => value !== "syc-openai-compatible")
                      .map(([value, label]) => (
                        <option value={value} key={value}>
                          {label}
                        </option>
                      ))}
                  </select>
                </label>
                {(() => {
                  const meta = isMimoForm ? MIMO_FORM_META :
                    PROVIDER_FORM_META[form.type as Exclude<ApiProviderType, "syc-openai-compatible">] ||
                    PROVIDER_FORM_META.custom;
                  return (
                    <>
                      <div className="provider-form-guide full">
                        <b>{isMimoForm ? "小米 MiMo" : TYPE_LABEL[form.type]}</b>
                        <span>{meta.help}</span>
                      </div>
                      <label className="field full">
                        {meta.baseUrlLabel}
                        <input
                          value={form.baseUrl}
                          onChange={(e) =>
                            setForm({ ...form, baseUrl: e.target.value })
                          }
                          placeholder={meta.baseUrlPlaceholder}
                        />
                      </label>
                      <label className="field">
                        {meta.keyLabel}
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={form.apiKey}
                          onChange={(e) =>
                            setForm({ ...form, apiKey: e.target.value })
                          }
                          placeholder={
                            editingId ? "留空表示不修改" : meta.keyPlaceholder
                          }
                        />
                        {mimoKeyError && <small className="danger-text">{mimoKeyError}</small>}
                      </label>
                      <label className="field">
                        {meta.modelLabel}
                        <input
                          value={form.defaultModel}
                          onChange={(e) =>
                            setForm({ ...form, defaultModel: e.target.value })
                          }
                          placeholder={meta.modelPlaceholder}
                        />
                        {editingProvider &&
                          !["bfl", "fashn"].includes(editingProvider.type) && (
                            <button
                              type="button"
                              className="secondary"
                              style={{ marginTop: 6 }}
                              disabled={!!busy}
                              onClick={() => void fetchModels()}
                            >
                              {busy === "models" ? "获取中…" : "获取模型列表"}
                            </button>
                          )}
                        {providerModels.length > 0 && (
                          <select
                            style={{ marginTop: 6 }}
                            value=""
                            onChange={(e) => {
                              if (e.target.value)
                                setForm({ ...form, defaultModel: e.target.value });
                            }}
                          >
                            <option value="">从列表选择模型…</option>
                            {providerModels.filter((model) => !isMimoForm || isMimo26Model(model)).map((model) => (
                              <option key={model} value={model}>{model}</option>
                            ))}
                          </select>
                        )}
                      </label>
                    </>
                  );
                })()}
                <label className="field full">
                  备注
                  <textarea
                    maxLength={500}
                    value={form.notes}
                    onChange={(e) =>
                      setForm({ ...form, notes: e.target.value })
                    }
                    placeholder="可选：用途、额度或模型说明"
                  />
                </label>
                <label className="check-item">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) =>
                      setForm({ ...form, enabled: e.target.checked })
                    }
                  />
                  启用此提供商
                </label>
              </div>
              <section className="provider-test-section">
                <div className="settings-form-heading">
                  <div>
                    <h3>连接测试</h3>
                    <small>
                      {isMimoForm || editingMimoModel
                        ? "保存后可测试连接，再用测试图片验证视觉识别。"
                        : "每个 API 配置都需要完成基础连接与真实图片能力测试。"}
                    </small>
                  </div>
                </div>
                {editingProvider ? (
                  <div className="syc-test-grid">
                    <article>
                      <b>基础连接</b>
                      <span>
                        {TEST_STATUS_LABEL[editingProvider.lastTestStatus]}
                      </span>
                      <small>
                        {editingProvider.lastTestAt
                          ? new Date(editingProvider.lastTestAt).toLocaleString(
                              "zh-CN",
                            )
                          : "读取模型或服务状态"}
                      </small>
                      {editingProvider.lastError && (
                        <p className="danger-text">
                          {editingProvider.lastError}
                        </p>
                      )}
                      <button
                        className="secondary"
                        disabled={!!busy}
                        onClick={() => void test(editingProvider, "connection")}
                      >
                        {busy === `${editingProvider.id}:connection`
                          ? "测试中…"
                          : "测试连接"}
                      </button>
                    </article>
                    {editingProvider.type === "deepseek" ? (
                      <article>
                        <b>文本能力</b>
                        <span>可用</span>
                        <small>
                          Prompt优化 · 咒语改写 · 商品规则整理 · 负面约束生成 · QC报告总结 · 爆款研究
                        </small>
                        <p>
                          DeepSeek 只用于文本理解与推理，不作为图片生成或图片编辑模型，无需图片能力测试。
                        </p>
                      </article>
                    ) : (<>
                    {!editingMimoModel && <article>
                      <b>真实图片能力</b>
                      <span>
                        {editingProvider.lastImageTestStatus === "success"
                          ? "可用"
                          : TEST_STATUS_LABEL[editingProvider.lastImageTestStatus || "untested"]}
                      </span>
                      <small>
                        {editingProvider.lastImageTestAt
                          ? new Date(
                              editingProvider.lastImageTestAt,
                            ).toLocaleString("zh-CN")
                          : editingProvider.type === "bfl" ||
                              editingProvider.type === "fashn"
                            ? "使用已保存的服装图与模特图测试"
                            : "会产生一次真实模型调用"}
                      </small>
                      {editingProvider.lastImageTestError && (
                        <p className="danger-text">
                          {editingProvider.lastImageTestError}
                        </p>
                      )}
                      {testImage && (
                        <a href={testImage} target="_blank" rel="noreferrer">
                          <img
                            src={testImage}
                            alt={`${editingProvider.name}真实图片测试结果`}
                          />
                        </a>
                      )}
                      <button
                        className="secondary"
                        disabled={!!busy}
                        onClick={() => void test(editingProvider, "image")}
                      >
                        {busy === `${editingProvider.id}:image`
                          ? "生成中…"
                          : "测试图片生成"}
                      </button>
                    </article>}
                    {editingProviderSupportsVision && (
                      <article>
                        <b>视觉模型</b>
                        <span>
                          {editingProvider.lastVisionTestStatus === "success"
                            ? "视觉模型正常"
                            : TEST_STATUS_LABEL[editingProvider.lastVisionTestStatus || "untested"]}
                        </span>
                        <small>
                          {editingProvider.lastVisionTestAt
                            ? `${new Date(editingProvider.lastVisionTestAt).toLocaleString("zh-CN")}${editingProvider.lastVisionTestLatencyMs ? ` · ${editingProvider.lastVisionTestLatencyMs}ms` : ""}`
                            : "真实发送一张测试图片并验证识别结果"}
                        </small>
                        {editingProvider.lastVisionTestError && (
                          <p className="danger-text">{editingProvider.lastVisionTestError}</p>
                        )}
                        <button
                          className="secondary"
                          disabled={!!busy}
                          onClick={() => void test(editingProvider, "vision")}
                        >
                          {busy === `${editingProvider.id}:vision`
                            ? "识别中…"
                            : "测试视觉模型"}
                        </button>
                      </article>
                    )}
                    </>
                    )}
                  </div>
                ) : (
                  <div className="notice">
                    {isMimoForm ? "请先保存当前 API 配置。" : "请先保存当前 API 配置，再运行连接、图片和视觉测试。"}
                  </div>
                )}
              </section>
              <div className="settings-dialog-actions">
                {editingProvider && (
                  <button
                    className="danger"
                    disabled={!!busy}
                    onClick={() => void remove(editingProvider)}
                  >
                    删除配置
                  </button>
                )}
                <span />
                <button
                  className="secondary"
                  disabled={!!busy}
                  onClick={closeDialog}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={
                    !!busy ||
                    !form.name ||
                    !form.baseUrl ||
                    !form.defaultModel ||
                    (!editingId && !form.apiKey)
                  }
                  onClick={() => void submit()}
                >
                  {busy === "save"
                    ? "保存中…"
                    : editingId
                      ? "保存修改"
                      : "保存配置"}
                </button>
              </div>
              {!isMimoForm && <div className="notice">
                填写 API
                根地址时，兼容接口会自动使用图片生成端点；也可以填写完整图片编辑端点。保存后无需把完整密钥显示在网页上。
              </div>}
            </div>
          </section>
        </div>
      )}

    </div>
  );
}
