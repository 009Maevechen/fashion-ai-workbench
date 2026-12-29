import { z } from "zod";

const stance = z.enum(["parallel", "staggered", "crossed", "raised", "seated_or_crouched", "other", "out_of_frame", "unclear"]);
const footHeight = z.enum(["roughly_level", "screen_left_lower", "screen_right_lower", "not_comparable"]);
const observation = z.object({
  reference: z.string().trim().min(1).max(180),
  result: z.string().trim().min(1).max(180),
  verdict: z.enum(["matched", "different", "out_of_frame", "unclear"]),
});
const visualMatch = observation.extend({ verdict: z.enum(["matched", "different", "unclear"]) });
const schema = z.object({
  legStance: z.object({ reference: stance, result: stance }),
  footHeight: z.object({ reference: footHeight, result: footHeight }),
  head: observation,
  torso: observation,
  arms: observation,
  legs: observation,
  feet: observation,
  cameraPerspective: visualMatch.optional(),
  scene: visualMatch.optional(),
  framing: visualMatch.optional(),
});

export type PoseAnatomyCheck = {
  status: "passed" | "failed" | "needs_review";
  issues: string[];
  observations?: z.infer<typeof schema>;
};

const stanceLabel: Record<z.infer<typeof stance>, string> = {
  parallel: "双腿并排站立", staggered: "双脚前后错开", crossed: "双腿交叉", raised: "单腿抬起",
  seated_or_crouched: "坐姿或蹲姿", other: "其他腿部动作", out_of_frame: "腿部在画外", unclear: "腿部动作看不清",
};
const regions = { head: "头部朝向", torso: "躯干和骨盆", arms: "双臂和手", legs: "双腿和膝盖", feet: "双脚落点和支撑" } as const;

export function assessPoseAnatomy(raw: unknown): PoseAnatomyCheck {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path.join(".")))].filter(Boolean);
    return { status: "needs_review", issues: [`人体姿势验收缺少可核对的证据${fields.length ? `（${fields.slice(0, 4).join("、")}）` : ""}`] };
  }
  const observations = parsed.data;
  const mismatches: string[] = [], uncertainties: string[] = [];
  const { legStance, footHeight } = observations;
  if (legStance.reference === "unclear" || legStance.result === "unclear") uncertainties.push("双腿的交叉、迈步或支撑关系看不清");
  else if (legStance.reference !== legStance.result)
    mismatches.push(`参考图${stanceLabel[legStance.reference]}，结果${stanceLabel[legStance.result]}`);
  if (footHeight.reference !== "not_comparable" && footHeight.result !== "not_comparable" && footHeight.reference !== footHeight.result)
    mismatches.push("两只脚在画面中的明显高低关系与参考图不同");
  const groups = Object.keys(regions) as Array<keyof typeof regions>;
  for (const region of groups) {
    const { verdict, reference, result } = observations[region];
    if (verdict === "different") mismatches.push(`${regions[region]}未跟随参考图：参考${reference}；结果${result}`);
    if (verdict === "unclear") uncertainties.push(`${regions[region]}证据不足：参考${reference}；结果${result}`);
  }
  if (observations.cameraPerspective) {
    const { verdict, reference, result } = observations.cameraPerspective;
    if (verdict === "different") {
      mismatches.push(`机位俯仰、透视或画外裁切未跟随参考图：参考${reference}；结果${result}`);
    } else if (verdict === "unclear") {
      uncertainties.push(`机位与透视证据不足：参考${reference}；结果${result}`);
    }
  }
  if (observations.legs.verdict === "out_of_frame" && legStance.reference !== "out_of_frame")
    uncertainties.push("双腿可见情况的验收记录互相矛盾");
  if (groups.every(region => observations[region].verdict === "out_of_frame"))
    uncertainties.push("两张图中都没有可核验的人体动作");
  return { status: mismatches.length ? "failed" : uncertainties.length ? "needs_review" : "passed",
    issues: [...mismatches, ...uncertainties], observations };
}
