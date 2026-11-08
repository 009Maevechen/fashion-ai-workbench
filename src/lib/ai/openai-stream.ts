type StreamChunk = {
  choices?: Array<{
    delta?: { content?: unknown };
    message?: { content?: unknown };
  }>;
};

function streamText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) return value.map(streamText).join("");
  const record = value as Record<string, unknown>;
  for (const key of ["text", "content", "value"]) {
    const text = streamText(record[key]);
    if (text) return text;
  }
  return "";
}

/** Parse OpenAI-compatible SSE while ignoring keep-alives and usage-only chunks. */
export function parseOpenAiChatStream(body: string) {
  const parts: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const chunk = JSON.parse(payload) as StreamChunk;
      const choice = chunk.choices?.[0];
      const text = streamText(choice?.delta?.content ?? choice?.message?.content);
      if (text) parts.push(text);
    } catch {
      // A malformed event must not discard valid chunks already received.
    }
  }
  return parts.join("");
}
