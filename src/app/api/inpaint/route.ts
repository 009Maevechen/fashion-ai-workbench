import { NextResponse } from "next/server";

/**
 * 旧的内部局部重绘提交接口已停用。
 * 现有局部返修统一走「外部局部返修」流程（/api/external-repair/*），
 * 不再调用第三方生图 API 执行内部局部重绘。
 */
export async function POST() {
  return NextResponse.json(
    {
      error:
        "内部局部重绘已停用，请使用工作台的「外部局部返修」流程（下载素材 → 到外部编辑 → 导入修复图）。",
      code: "internal_inpaint_disabled",
    },
    { status: 410 },
  );
}
