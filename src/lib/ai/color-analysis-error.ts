type Issue = { path?: unknown[]; expected?: string };

/** 将模型响应校验失败解释为可操作的中文，保留具体字段，不把内部 JSON 当成提示。 */
export function describeColorAnalysisError(error: unknown): string {
  const candidate = error as { issues?: Issue[] } | null;
  if (candidate && Array.isArray(candidate.issues)) {
    const issues = candidate.issues;
    const boxIssues = issues.filter(issue => issue.path?.includes("boundingBox") || issue.path?.includes("stripeSampleBoxes"));
    if (boxIssues.length) {
      const indexes = [...new Set(boxIssues.map(issue => issue.path?.[0] === "colors" && typeof issue.path[1] === "number" ? issue.path[1] + 1 : undefined).filter(index => index !== undefined))];
      return `模型返回的${indexes.length ? `第 ${indexes.slice(0, 12).join("、")} 款` : "服装"}定位框坐标无效或超出图片范围，请在颜色参考图上重新框选对应服装。`;
    }
    const labels: Record<string, string> = { name: "颜色名称", hex: "颜色色号", colorRegions: "局部配色", designDetails: "设计细节", materialFeatures: "面料说明", structureDifferences: "结构说明", colors: "色款列表", confidence: "识别置信度", garmentCount: "服装件数", primaryColor: "主体颜色", primaryHex: "主体色号", secondaryColors: "局部配色", trimColors: "包边条纹配色", buttonColors: "五金配色", printColors: "图案配色", fabricAppearance: "面料观察", designDifferences: "设计观察", conflicts: "参考图待确认事项" };
    const fields = [...new Set(issues.map(issue => {
      const path = issue.path || [];
      const index = path[0] === "colors" && typeof path[1] === "number" ? `第 ${path[1] + 1} 款的` : "";
      const key = path.findLast(part => typeof part === "string" && labels[part]);
      return `${index}${typeof key === "string" ? labels[key] : "识别信息"}${issue.expected === "array" ? "应为列表" : "格式不正确"}`;
    }))];
    return `识别模型返回的数据格式不正确：${fields.slice(0, 6).join("；")}。请重新识别或手动补充对应信息，原始素材已保留。`;
  }
  return error instanceof Error ? error.message : "未知错误";
}
