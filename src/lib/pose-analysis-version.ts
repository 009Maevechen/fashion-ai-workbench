/**
 * 姿势参考图识别规则的版本。识别规则改动后，旧的识别结果（可能把大半身构图误写成
 * “全身、从头顶到脚踝”）不能继续沿用，生成前要按新规则重新识别。
 */
export const POSE_ANALYSIS_VERSION = "pose-analysis-v7-camera-perspective-structured";
/** 朝向、四肢、裁切、机位透视与构图描述需要完整通过生成和姿势库接口。 */
export const POSE_INSTRUCTION_MAX_LENGTH = 2000;
