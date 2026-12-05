import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {fashnInpaintInstruction,fashnPoseInstruction,fashnRecolorInstruction} from "../src/lib/ai/prompts/fashn-edit";

test("FASHN 三姿势指令要求只改姿势、保留人物与服装细节、不复制参考图人物",()=>{
  const text=fashnPoseInstruction({face:false,background:true});
  assert.match(text,/Change only the model's pose/);
  assert.match(text,/pockets, seams, buttons/);
  assert.match(text,/Keep the background and lighting from the base image/);
  assert.match(text,/Do not show the face/);
  assert.match(text,/Never copy the person, clothing or background from the reference image/);
  assert.match(fashnPoseInstruction({face:true,background:false}),/The face may be visible/);
});

test("FASHN 复色指令写明目标 HEX 和颜色名，只改服装颜色",()=>{
  const text=fashnRecolorInstruction({colorName:"砖红色",hex:"#9f5c50",garmentArea:"毛衣主体"});
  assert.match(text,/Recolor only the garment \(毛衣主体\) to the target color #9F5C50 \(砖红色\)/);
  assert.match(text,/Keep the person, face, pose/);
  assert.match(fashnRecolorInstruction({colorName:"冷白色",hex:"无效"}),/target color 冷白色;/);
});

test("FASHN 局部重绘指令限定在选区内",()=>{
  assert.match(fashnInpaintInstruction("把袖口改成罗纹"),/^Edit only inside the masked area: 把袖口改成罗纹 Keep everything outside the mask/);
});

test("模型分配允许 FASHN 用于三姿势和复色，BFL 仍只用于换装；高清放大不调用 FASHN",()=>{
  for(const file of ["../src/components/WorkflowModelAssignment.tsx","../src/components/workbench/WorkflowModelSelector.tsx"]){
    const source=readFileSync(new URL(file,import.meta.url),"utf8");
    assert.match(source,/return provider\.type !== "bfl";/);
    assert.doesNotMatch(source,/provider\.type !== "fashn"/);
  }
  const workflow=readFileSync(new URL("../src/lib/workflow.ts",import.meta.url),"utf8");
  assert.match(workflow,/if \(choice\.type === "bfl"\)\n\s+throw new Error\(\n\s+`当前模型 \$\{choice\.name\} 不支持“商品图＋姿势参考图”/);
  assert.match(workflow,/: fashnPoseInstruction\(\{/);
  assert.match(workflow,/editInstruction: currentRecolorEditInstruction\(task\)/);
  assert.match(workflow,/editInstruction: fashnInpaintInstruction\(/);
  const enhance=readFileSync(new URL("../src/app/api/projects/[id]/enhance-product/route.ts",import.meta.url),"utf8");
  assert.match(enhance,/choice\.type==="fashn"\|\|choice\.type==="bfl"/);
});

test("FASHN 三姿势指令要求按参考图同样的身体部位裁切，不拉成全身",()=>{
  assert.match(fashnPoseInstruction({face:false,background:true}),/Crop the image at the same body parts as the reference image/);
  assert.match(fashnPoseInstruction({face:false,background:true}),/do not zoom out to a full-body shot/);
});

test("三姿势参考图直接换装：只换当前品类，姿势景别裁切和其余穿搭照参考图",async()=>{
  const {fashnReferenceTryonInstruction}=await import("../src/lib/ai/prompts/fashn-edit");
  const text=fashnReferenceTryonInstruction("半身裙");
  assert.match(text,/^Replace only the skirt with the product garment/);
  assert.match(text,/pockets, pocket flaps, buttons, seams, stitching/);
  assert.match(text,/metallic, foil or coated surface finish with its exact coverage and shine/);
  assert.match(text,/Keep the person, pose, framing, crop, background and all other clothing and accessories exactly as in the model image/);
  assert.match(fashnReferenceTryonInstruction("未知品类"),/Replace only the garment/);
  const workflow=readFileSync(new URL("../src/lib/workflow.ts",import.meta.url),"utf8");
  assert.match(workflow,/const referenceTryon = choice\.type === "fashn";/);
  assert.match(workflow,/\? \[reference, \(referenceShowsBack\(reference\) && poseBackImage\) \|\| tryonGarment!\]/);
  assert.match(workflow,/sourceModelImage: referenceTryon \? reference : v\.sourceImage/);
  assert.match(workflow,/只能接收一张服装图，无法使用已确认的细节图/);
  const provider=readFileSync(new URL("../src/lib/ai/providers/fashn.ts",import.meta.url),"utf8");
  assert.match(provider,/const tryon=input\.workflow==="tryon"\|\|Boolean\(input\.referenceTryon\)/);
});
