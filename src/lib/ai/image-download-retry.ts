export function retryableImageDownloadError(error: unknown) {
  const message =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return /fetch failed|network|socket|ECONNRESET|EPIPE|ETIMEDOUT|UND_ERR|aborted|terminated|HTTP (?:408|429|5\d\d)/i.test(
    message,
  );
}
