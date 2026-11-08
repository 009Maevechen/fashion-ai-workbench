export type SycImageRequestOptions = {
  stream: boolean;
  partialImages: number;
  returnBase64: boolean;
  codexCliCompatible: boolean;
};

/**
 * Image edits can remain silent long enough for SYC's CDN to close a normal
 * request. Always stream edits and request at least one partial image so the
 * connection receives progress before the final image is ready. Text-only
 * generations still respect the user's stream switch.
 */
export function sycImageTransportOptions<T extends SycImageRequestOptions>(
  options: T,
  inputImageCount: number,
): T {
  if (inputImageCount <= 0 || options.stream) return options;
  return {
    ...options,
    stream: true,
    partialImages: Math.max(1, options.partialImages),
  };
}

/**
 * Keep the wire request consistent with the switches shown in the SYC dialog.
 * `partial_images` is a streaming-only option; sending it with stream disabled
 * makes some compatible gateways close the request instead of returning JSON.
 */
export function sycImageRequestFields(options: SycImageRequestOptions) {
  return {
    ...(options.returnBase64 ? { response_format: "b64_json" } : {}),
    ...(options.stream
      ? { stream: true, partial_images: options.partialImages }
      : {}),
    ...(options.codexCliCompatible ? { codexCli: true } : {}),
  };
}
