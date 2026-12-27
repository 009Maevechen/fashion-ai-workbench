import type { GenerateInput } from "./types";

export const GEMINI_DEFAULT_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta";
export const GEMINI_DEFAULT_IMAGE_MODEL = "gemini-nano-banana-2.1";
export const GEMINI_API_REVISION = "2026-05-20";
export const GEMINI_MAX_REFERENCE_IMAGES = 14;

export const DASHSCOPE_DEFAULT_BASE_URL =
  "https://dashscope.aliyuncs.com/api/v1";
export const DASHSCOPE_DEFAULT_IMAGE_MODEL = "qwen-image-2.1-turbo";
export const DASHSCOPE_MAX_REFERENCE_IMAGES = 10;

export type GeminiImageBlock = {
  type?: string;
  data?: string;
  mime_type?: string;
  mimeType?: string;
};

export type GeminiInteractionResponse = {
  output_image?: GeminiImageBlock;
  outputs?: GeminiImageBlock[];
  steps?: Array<{
    type?: string;
    data?: string;
    mime_type?: string;
    mimeType?: string;
    content?: GeminiImageBlock[];
  }>;
  candidates?: Array<{
    content?: {
      parts?: Array<{
        inlineData?: { data?: string; mimeType?: string };
        inline_data?: { data?: string; mime_type?: string };
        text?: string;
      }>;
    };
  }>;
  error?: { code?: number | string; message?: string; status?: string } | string;
  message?: string;
};

export type DashScopeResponse = {
  output?: {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        role?: string;
        content?: Array<{ image?: string; text?: string }>;
      };
    }>;
    results?: Array<{ url?: string }>;
  };
  code?: string;
  message?: string;
  request_id?: string;
};

const SUPPORTED_RATIOS: Array<{ label: string; value: number }> = [
  { label: "1:1", value: 1 },
  { label: "2:3", value: 2 / 3 },
  { label: "3:2", value: 3 / 2 },
  { label: "3:4", value: 3 / 4 },
  { label: "4:3", value: 4 / 3 },
  { label: "4:5", value: 4 / 5 },
  { label: "5:4", value: 5 / 4 },
  { label: "9:16", value: 9 / 16 },
  { label: "16:9", value: 16 / 9 },
];

export function geminiInteractionsEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return `${GEMINI_DEFAULT_BASE_URL}/interactions`;
  if (/\/interactions$/i.test(trimmed)) return trimmed;
  if (/\/v1(?:beta|alpha)?$/i.test(trimmed)) return `${trimmed}/interactions`;
  return `${trimmed}/v1beta/interactions`;
}

export function geminiModelsEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return `${GEMINI_DEFAULT_BASE_URL}/models`;
  const root = trimmed.replace(/\/interactions$/i, "");
  if (/\/models$/i.test(root)) return root;
  if (/\/v1(?:beta|alpha)?$/i.test(root)) return `${root}/models`;
  return `${root}/v1beta/models`;
}

function parseDataUrl(value: string): { mimeType: string; data: string } {
  const match = value.match(/^data:([^;,]+);base64,(.+)$/);
  if (!match) {
    throw new Error("Gemini 生图输入图片不是有效的 Base64 Data URL");
  }
  return { mimeType: match[1], data: match[2] };
}

function resolveAspectRatio(size?: { width: number; height: number }): string | undefined {
  if (!size || size.width <= 0 || size.height <= 0) return undefined;
  const target = size.width / size.height;
  let best = SUPPORTED_RATIOS[0];
  let bestDiff = Math.abs(target - best.value);
  for (const candidate of SUPPORTED_RATIOS.slice(1)) {
    const diff = Math.abs(target - candidate.value);
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return best.label;
}

function resolveImageSize(size?: { width: number; height: number }): "1K" | "2K" | "4K" {
  if (!size) return "1K";
  const longest = Math.max(size.width, size.height);
  if (longest >= 3200) return "4K";
  if (longest >= 1600) return "2K";
  return "1K";
}

export function buildGeminiInteractionRequest(input: GenerateInput, model: string) {
  const items: Array<
    | { type: "text"; text: string }
    | { type: "image"; mime_type: string; data: string }
  > = [{ type: "text", text: input.prompt }];

  const selectedImages = input.images.slice(0, GEMINI_MAX_REFERENCE_IMAGES);
  for (const image of selectedImages) {
    const { mimeType, data } = parseDataUrl(image);
    items.push({ type: "image", mime_type: mimeType, data });
  }
  if (input.mask && selectedImages.length < GEMINI_MAX_REFERENCE_IMAGES) {
    const { mimeType, data } = parseDataUrl(input.mask);
    items.push({ type: "image", mime_type: mimeType, data });
  }

  const aspectRatio = resolveAspectRatio(input.options.size);
  const imageSize = resolveImageSize(input.options.size);

  return {
    model,
    input: items,
    response_format: {
      type: "image" as const,
      ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
      image_size: imageSize,
    },
  };
}

export function parseGeminiInteractionImage(data: GeminiInteractionResponse): {
  imageBase64: string;
  mimeType: string;
} {
  if (data.output_image?.data) {
    return {
      imageBase64: data.output_image.data,
      mimeType:
        data.output_image.mime_type || data.output_image.mimeType || "image/png",
    };
  }

  const outputs = Array.isArray(data.outputs) ? data.outputs : [];
  for (let i = outputs.length - 1; i >= 0; i -= 1) {
    const item = outputs[i];
    if (item?.type === "image" && item.data) {
      return {
        imageBase64: item.data,
        mimeType: item.mime_type || item.mimeType || "image/png",
      };
    }
  }

  const steps = Array.isArray(data.steps) ? data.steps : [];
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step?.type === "image" && step.data) {
      return {
        imageBase64: step.data,
        mimeType: step.mime_type || step.mimeType || "image/png",
      };
    }
    const content = Array.isArray(step?.content) ? step.content : [];
    for (let j = content.length - 1; j >= 0; j -= 1) {
      const part = content[j];
      if (part?.type === "image" && part.data) {
        return {
          imageBase64: part.data,
          mimeType: part.mime_type || part.mimeType || "image/png",
        };
      }
    }
  }

  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  for (const candidate of candidates) {
    const parts = candidate.content?.parts || [];
    for (const part of parts) {
      const inline = part.inlineData || part.inline_data;
      if (inline?.data) {
        const mime =
          ("mimeType" in inline ? inline.mimeType : undefined) ||
          ("mime_type" in inline ? inline.mime_type : undefined) ||
          "image/png";
        return { imageBase64: inline.data, mimeType: mime };
      }
    }
  }

  throw new Error("Gemini Nano Banana 未返回图片数据，请检查提示词或内容安全拦截说明");
}

export function dashscopeGenerationEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return `${DASHSCOPE_DEFAULT_BASE_URL}/services/aigc/multimodal-generation/generation`;
  }
  if (/\/services\/aigc\/multimodal-generation\/generation$/i.test(trimmed)) {
    return trimmed;
  }
  const withoutCompat = trimmed.replace(/\/compatible-mode\/v1$/i, "/api/v1");
  if (/\/api\/v1$/i.test(withoutCompat)) {
    return `${withoutCompat}/services/aigc/multimodal-generation/generation`;
  }
  return `${withoutCompat}/api/v1/services/aigc/multimodal-generation/generation`;
}

export function dashscopeModelsEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(trimmed || DASHSCOPE_DEFAULT_BASE_URL);
    return `${parsed.origin}/compatible-mode/v1/models`;
  } catch {
    return "https://dashscope.aliyuncs.com/compatible-mode/v1/models";
  }
}

function formatDashScopeSize(size?: { width: number; height: number }): string {
  if (!size || size.width <= 0 || size.height <= 0) return "1024*1024";
  const width = Math.max(512, Math.min(2048, Math.round(size.width)));
  const height = Math.max(512, Math.min(2048, Math.round(size.height)));
  return `${width}*${height}`;
}

export function buildDashScopeImageRequest(input: GenerateInput, model: string) {
  const content: Array<{ image: string } | { text: string }> = [];
  const selectedImages = input.images.slice(0, DASHSCOPE_MAX_REFERENCE_IMAGES);
  for (const image of selectedImages) {
    content.push({ image });
  }
  if (input.mask && selectedImages.length < DASHSCOPE_MAX_REFERENCE_IMAGES) {
    content.push({ image: input.mask });
  }
  content.push({ text: input.prompt });

  const parameters: Record<string, unknown> = {
    size: formatDashScopeSize(input.options.size),
    n: 1,
    watermark: false,
  };
  if (typeof input.options.seed === "number" && Number.isFinite(input.options.seed)) {
    parameters.seed = Math.max(0, Math.floor(input.options.seed));
  }

  return {
    model,
    input: {
      messages: [
        {
          role: "user" as const,
          content,
        },
      ],
    },
    parameters,
  };
}

export function parseDashScopeImage(data: DashScopeResponse): {
  temporaryImageUrl?: string;
  imageBase64?: string;
  mimeType?: string;
} {
  const choices = data.output?.choices || [];
  for (const choice of choices) {
    const content = choice.message?.content || [];
    for (const part of content) {
      if (part.image) {
        const match = part.image.match(/^data:([^;,]+);base64,(.+)$/);
        if (match) {
          return { mimeType: match[1], imageBase64: match[2] };
        }
        return { temporaryImageUrl: part.image };
      }
    }
  }
  const results = data.output?.results || [];
  for (const item of results) {
    if (item.url) {
      return { temporaryImageUrl: item.url };
    }
  }
  throw new Error("千问图像接口未返回图片地址，请检查提示词或账户额度");
}
