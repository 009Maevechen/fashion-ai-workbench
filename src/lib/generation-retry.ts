/**
 * 生图请求一旦开始发送，就无法可靠判断服务商是否已经受理或计费。
 * 因此任何错误都不得由工作台自动重提；再次生成必须来自用户明确点击。
 * 保留这个导出是为了让旧调用点也安全地得到“禁止自动重试”。
 */
export function isRetryableGenerationError(message: string) {
  void message;
  return false;
}

export type GenerationFailureStage =
  | "not_submitted"
  | "submitted"
  | "result_received";

export function generationCostDisclosure(stage: GenerationFailureStage) {
  if (stage === "not_submitted")
    return "生图请求尚未提交给服务商，本次不会产生生图调用费用。工作台没有自动重试、没有切换模型。";
  if (stage === "result_received")
    return "服务商已经返回生成结果，本次很可能已经产生费用；失败发生在下载、校验或保存阶段。工作台已停止，没有自动重试、没有切换模型、没有再次提交。请先查看历史任务和服务商调用记录，再决定是否手动重新生成。";
  return "生图请求已经提交，但工作台没有取得可确认结果；服务商是否已经受理或计费，只能以服务商调用记录和账单为准。工作台已停止，没有自动重试、没有切换模型、没有再次提交。请先核对记录，再决定是否手动重新生成。";
}

export function explainPreSubmissionError(message: string) {
  if (/生图请求尚未提交|不会产生生图调用费用/.test(message)) return message;
  return `${message} ${generationCostDisclosure("not_submitted")}`;
}

export function explainWorkflowFailure(message: string) {
  if (message.startsWith("复色配色识别未完成，图片生成尚未提交："))
    return explainPreSubmissionError(`${message} 参考图识别是否计费，以识别服务商调用记录为准。`);
  // 本地审核在本次生图及抹除前拦截，不能附加“可能已扣费”的通用说明。
  if (message.startsWith("本地调用前审核："))
    return explainPreSubmissionError(message);
  if (/没有自动重试|不会自动重试|不会.*自动重复提交/.test(message))
    return message;
  return `${message} 工作台已停止，没有自动重试、没有切换模型、没有再次提交。任务中心没有出现对应单张生成任务，不代表没有调用过生图服务：抹除模特原服装这类前置步骤不会生成任务卡片。请打开任务中心里的“可能已扣费的调用”清单核对，并以服务商调用记录和账单为准。`;
}

export function isSensitiveInputGenerationError(message: string) {
  return /input image may contain sensitive information|input image.*sensitive|输入图片.*敏感|敏感信息/i.test(
    message,
  );
}

export type ProviderContentSafetyStage = "input_image" | "output_image" | "input_text";

export function providerContentSafetyStage(
  message: string,
): ProviderContentSafetyStage | undefined {
  if (/output image.*sensitive|OutputImageRiskDetection|输出图片.*敏感/i.test(message))
    return "output_image";
  if (/input text.*sensitive|InputTextRiskDetection|输入文本.*敏感/i.test(message))
    return "input_text";
  if (
    isSensitiveInputGenerationError(message) ||
    /InputImageRiskDetection|ContentSecurityDetection/i.test(message)
  )
    return "input_image";
}

type GenerationWorkflow = "tryon" | "pose" | "recolor" | "inpaint";
const OUTPUT_SAFETY_EXPLANATION = "服务商未返回候选图或具体审核标签，无法确认具体触发项；这条错误也不构成输入素材已通过全部审核的证明。请人工核对本次素材、商品实际覆盖范围和任务指令；若认为属于误判，可提供 Request ID 向火山申请核查。";

/**
 * 将供应商的内容安全拒绝翻译成用户能直接处理的说明。这里不会改图、换模型或
 * 绕过供应商审核；HTTP 状态和 Request ID 仍保留，便于在方舟控制台追查。
 */
export function explainGenerationError(
  message: string,
  workflow: GenerationWorkflow,
  stage: GenerationFailureStage = "submitted",
) {
  const costDisclosure = generationCostDisclosure(stage);
  const safetyStage = providerContentSafetyStage(message);
  if (!safetyStage)
    return `${message} ${costDisclosure}`;

  const requestId = message.match(/request\s*id\s*:\s*([\w-]+)/i)?.[1];
  const action =
    safetyStage === "output_image"
      ? OUTPUT_SAFETY_EXPLANATION
      : safetyStage === "input_text"
        ? "服务商拒绝了文字指令。请保留服装类别、姿势、景别和商品细节等专业描述，删除与商品展示无关的身体或暗示性措辞后再人工提交。"
        :
    workflow === "tryon"
      ? "请先检查模特参考图和服装产品图：优先换用穿着更保守、无遮挡的模特图；产品拼图请框选单件完整服装，排除脸部、胸部、腿部等无关人体区域后再生成。"
      : workflow === "pose"
        ? "请更换合规的姿势参考图或已确认换装底图，避免大面积裸露皮肤、内衣式构图或敏感姿态后再生成。"
        : workflow === "recolor"
          ? "请更换合规的已确认换装底图或颜色参考图；颜色参考尽量只保留服装区域，排除无关人体区域后再复色。"
          : "请检查原图和局部修改参考图，换用合规图片后再生成。";

  const policy = "工作台不会修改输入、切换模型、制作替代素材或对内容安全拒绝自动重复提交。请人工复核或替换素材后再明确发起新任务。";
  const subject = safetyStage === "output_image" ? "生成候选图" : safetyStage === "input_text" ? "文字指令" : "输入图片";
  return [
    `火山方舟拒绝了${subject}：内容安全系统未允许本次请求继续（HTTP 400）。这不是 API Key、网络或模型配置故障。${policy}`,
    action,
    requestId ? `火山 Request ID：${requestId}` : "",
    costDisclosure,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * 历史任务可能保存过旧版本的“自动制作白底图后重提”说明。实际流程已经
 * 禁止该行为，展示旧任务时统一改成当前真实规则，原 Request ID 仍保留。
 */
export function normalizeStoredGenerationError(message: string) {
  return message
    .replace("输入素材已经通过，但服务商判定生成候选图不适合返回。请把姿势文字改成自然站立、正面或轻微侧身等专业电商动作，并保持目标服装真实覆盖范围；不要原样重复提交同一请求。", OUTPUT_SAFETY_EXPLANATION)
    .replace(
      /换装流程会尝试生成一次合规的白底纯服装参考图后重新提交；若仍失败会停止并保留真实原因，不会绕过平台审核。/g,
      "工作台不会修改输入、切换模型、制作替代素材或对内容安全拒绝自动重复提交。请人工复核或替换素材后再明确发起新任务。",
    )
    .replace(
      /换装流程可使用合规的白底纯服装参考图减少无关人体区域；若仍失败会停止并保留真实原因，不会绕过平台审核。/g,
      "工作台不会修改输入、切换模型、制作替代素材或对内容安全拒绝自动重复提交。请人工复核或替换素材后再明确发起新任务。",
    );
}
