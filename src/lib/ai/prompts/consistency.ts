import { confirmedGarmentFacts } from "@/lib/confirmed-garment";
import { confirmedGarmentQcPrompt } from "./confirmed-garment-qc";
import type { Job, Project } from "@/lib/db";
import type { GenerationWorkflow } from "../types";
import { isComplexColorway } from "@/lib/color-sets";
import { resolveRecolorReferenceEvidence } from "@/lib/recolor-reference-source";
import { productionGarmentProfileText } from "@/lib/garment-classification";
import { garmentDetailFieldFacts } from "@/lib/garment-detail-lock";
import { poseConsistencyInputs } from "@/lib/pose-task-contract";
import { resolvePoseReferenceSide } from "./pose";
import { describePartOverride, usesPartRecolor } from "@/lib/part-recolor";
import { GARMENT_VISUAL_EVIDENCE_RULE, garmentReferenceNoteEvidence } from "@/lib/garment-evidence-policy";
import { confirmedButtonCountPrompt } from "@/lib/garment-button-count";
import { currentRecolorQcPrompt } from "./recolor-task";

function poseGarmentOnlyPrompt(job: Job) {
  const inputs = poseConsistencyInputs(job, "待检结果", false);
  const garment = inputs[0];
  const model = job.sourceModelImage || job.inputImages?.[0];
  const identityIndex = model && model !== garment ? 2 : 1;
  const extraEvidence = inputs.slice(identityIndex, -1).map((_, index) => `第${identityIndex + index + 1}张仅为同款服装补充证据`).join("；");

  return `第1张是确认的商品模特图，决定服装。第${identityIndex}张提供人物身份。${extraEvidence ? extraEvidence + "。" : ""}第${inputs.length}张是唯一待检结果。
把最后一张和第1张的服装按身体上的相对位置逐件比较，核对共同可见的版型、覆盖范围、衣长袖长、领口、袖口、门襟、拉链、下摆、口袋、纽扣、拼接、包边、印花、车线、面料纹理和固有色。侧缝蕾丝和饰带核对圆齿/波浪轮廓、宽度、间距和位置。可见细节丢失、变形、换色、新增或改位置时说明两张图的实际差异，设置对应项和 consistent 为 false。产品补充图只给首图未展示的同款部位提供依据，如侧面或背面；遇到朝向变化或边缘裁切，不能把自然遮挡或画外部位当成缺失。允许真实受力褶皱、透视及新环境照明产生的自然明暗。核对人物时仅比较两张图共同可见的可辨认特征；头脸被遮挡或裁掉时，说明可见证据，禁止编造差异。只评估商品服装和人物可见特征；背景、道具、构图和姿势由另一路检查。
返回 JSON：{"consistent":boolean,"score":0到100,"summary":"结论","issues":["可见差异"],"checks":{"singleSourceGarment":boolean,"silhouette":boolean,"material":boolean,"texture":boolean,"construction":boolean,"details":boolean,"color":boolean,"buttons":boolean,"pockets":boolean,"stripesTrimStitching":boolean,"graphics":boolean,"necklineSleeveHem":boolean,"symmetry":boolean,"extraDesigns":boolean,"missingDesigns":boolean,"person":boolean,"garmentFromModel":boolean}}。extraDesigns=true 表示没有新增设计，missingDesigns=true 表示没有缺失可见设计。`;
}

export function garmentConsistencyPrompt(
  workflow: GenerationWorkflow,
  project: Project,
  job: Job,
) {
  if (workflow === "tryon" && job.tryonEditTask?.confirmedGarmentSpec) return confirmedGarmentQcPrompt(job);
  if (workflow === "recolor" && job.recolorTask) return currentRecolorQcPrompt(job);
  if (workflow === "pose" && job.poseSceneSource === "reference") return poseGarmentOnlyPrompt(job);
  const profile = project.profile?.attributes || {};
  const poseSettings = project.settings?.pose;
  const poseSlotIndex = Math.max(0, (job.slot || 1) - 1);
  const poseReferenceSide =
    workflow === "pose"
      ? resolvePoseReferenceSide(
          (job.poseReferenceAnalysis?.referenceImage === job.poseReferenceImage
            ? job.poseReferenceAnalysis
            : poseSettings?.referenceAnalyses?.find(
            (analysis) => analysis.referenceImage === job.poseReferenceImage,
          ))?.garmentSide,
          job.poseInstruction || poseSettings?.poseInstructions?.[poseSlotIndex],
        )
      : "unknown";
  const poseReferenceGarmentClause =
    workflow === "pose" && job.poseReferenceImage
      ? "【姿势参考图服装隔离】姿势参考图中的服装不属于商品依据。结果里的服装若出现参考图人物衣服的款式、颜色、面料、领口、挂脖或吊带结构、肩宽、袖窿、门襟、纽扣、下摆或露肤范围，而与本次模特底图中已确认服装不一致，属于混入参考图服装，必须 extraDesigns=false、silhouette=false、consistent=false，并在 issues 写明混入了参考图的哪些服装特征。"
      : "";
  const poseMatchClause =
    workflow === "pose" && job.poseReferenceImage
      ? "【姿势逐项验收】把结果与姿势参考图对照：头部朝向、躯干转向、左右手的位置、手与衣服或身体的接触（拉裙摆、提衣角、扶腰、插兜等）、两腿位置和重心必须一致。保留动作要点时，人体比例、自然放松和服装受力造成的小幅关节角度差异允许；换道具和裁切不能算换姿势。结果沿用了人物底图的原姿势、躯干或骨盆朝向不一致、或任一侧手或腿的动作与本张参考图不同，必须 checks.poseLimbs=false、checks.composition=false、consistent=false，并在 issues 写明本张哪只手或哪条腿、哪个接触点不同。严格区分支撑腿、向前抬膝和向后勾脚，不得交换画面左右。姿势带来的衣服拉起、撑开和褶皱不算服装不一致。"
      : "";
  const scaleClause =
    workflow === "pose" || workflow === "recolor"
      ? "【服装大小比例验收】把结果与基准服装图对比，衣长、衣身宽度、肩宽、领口和翻领宽度、下摆位置、口袋和纽扣的大小与间距，相对人物身体的占比必须一致；允许自然透视，但衣服明显变长、变短、变宽、变窄、变大或变小，必须 silhouette=false、consistent=false，并在 issues 写明哪一项比例不同。【逐件按身体部位核对】把基准图和结果图里每件衣服的边界对到身体上：上衣下摆在髋/腰/大腿的哪一处、裤脚在脚踝上方多少或盖住鞋面哪里、袖口在手腕或肘部哪里、领口和腰线的位置，两张图必须落在同一身体位置；套装里的每一件都要核对，包括没有单独证据图的那一件（如裤子）。裤脚比基准图更长、更短或落点不同，必须 silhouette=false、consistent=false，并写明是哪一件、基准在什么位置、结果在什么位置。"
      : "";
  const poseBackClause =
    poseReferenceGarmentClause +
    (poseReferenceSide === "back"
      ? "【背面姿势验收】本张姿势参考图展示的是服装背面，结果也必须是背面视图。背面不应有正面专有的设计：正面的立体花朵、胸前或肩部装饰、正面印花与图案、正面领口造型、前襟/拉链/纽扣、正面纹理与肌理出现在背面，属于把正面设计混入背面，必须 extraDesigns=false、consistent=false，并在 issues 写明混入的具体正面设计。反过来，正面专有的设计在背面看不到不算缺失，不得因此判 missingDesigns=false 或扣分。背面结构以产品背面图/产品图中的背面视图为准，产品图里看不到背面时，背面保持简洁平整，不得凭空出现装饰或纹理。"
      : "");
  const poseViewClause = workflow === "pose"
    ? `【逐张朝向验收】本张识别朝向=${poseReferenceSide}，仅供辅助，始终以本张姿势参考图实际画面为准；独立比较躯干、骨盆是正面、背面还是侧面及转向角度，禁止按槽位编号假定朝向。背面画成正面、侧面转成正面或左右镜像均必须 poseView=false、composition=false、consistent=false。只评价本次唯一结果，不得把模特图、产品图或姿势参考图当成其他生成结果。`
    : "";
  const visualType = productionGarmentProfileText(project.garmentProfile);
  const known = job.confirmedGarmentSpec ? confirmedGarmentFacts(job.confirmedGarmentSpec, workflow === "recolor").join("；") : workflow === "pose"
    ? "以本次模特底图里已确认的服装为准，补充图仅核对未展示的同款部位"
    : workflow === "tryon"
    ? job.tryonEditTask?.garmentProtectedDetails.join("；") || "以本次实际提交的产品图为准"
    : [
    visualType,
    profile.fabric,
    profile.fabricTexture,
    profile.weaveStructure,
    profile.gradientDesign,
    profile.colorBlockLayout,
    profile.specialDesign,
    profile.neckline,
    profile.sleeveType,
    profile.trimColor,
  ]
    .filter(Boolean)
    .join("；");
  const color = project.targetColors?.find(
    (item) => item.id === job.targetColorId,
  );
  const referenceEvidence = resolveRecolorReferenceEvidence(color);
  const selectedMainColor = referenceEvidence.mainColorAuthority === "selected";
  const hasIndependentColorReferences =
    referenceEvidence.mode === "independent";
  const hasColorReference = referenceEvidence.images.length > 0;
  const variantDetails = referenceEvidence.designDetails.length
    ? referenceEvidence.designDetails.join("、")
    : "未识别到可靠的独立结构差异";
  const variantMaterial =
    referenceEvidence.materialFeatures || "未提供颜色参考图面料观察";
  const complexColorway =
    (color ? isComplexColorway(color) : false) ||
    Object.keys(referenceEvidence.colorMap).some(
      (part) => part !== "mainBody" && part !== "buttons",
    );
  const usableColorRegions = color?.colorRegions;
  const variantColors =
    complexColorway && usableColorRegions?.length
      ? usableColorRegions
          .map(
            (region) =>
              `${region.part}=${region.colorName}${region.hex ? `(${region.hex})` : ""}`,
          )
          .join("、")
      : `统一单色款必须检查全部可染色面料区域=${color?.name || job.colorName || "以第2张图为准"}${color?.hex ? `(${color.hex})` : ""}；衣身、领口、袖口、下摆、门襟、布质口袋及口袋盖、布质包边和装饰车线出现对比色即失败，仅纽扣、拉链和金属件可保留材质色`;
  const colorMapEntries = Object.entries(referenceEvidence.colorMap);
  const colorMapText = colorMapEntries.length
    ? colorMapEntries.map(([part, value]) => `${part}=${value}`).join("；")
    : "";
  const occlusionRule =
    color?.occlusion && color.occlusion !== "none"
      ? color.occlusionPolicy === "extend_uniform" && color.isUniformColor
        ? `参考图存在遮挡，但已确认整件为统一单色；检查遮挡区域是否只延续可见主体色，且没有虚构异色细节。`
        : `参考图存在遮挡且不可安全推断；结果不得为不可见区域虚构颜色或设计，否则判为不一致并列入人工审核。`
      : "参考图无遮挡推断问题。";
  const detailLock = job.confirmedGarmentSpec ? undefined : project.garmentDetailLock;
  // 换装任务保存的规则是本次提交的快照；用户随后换产品图不能改变历史结果的验收依据。
  const matchingLock = detailLock &&
    (workflow !== "tryon" || !job.inputImages?.[1] || detailLock.sourceImage === job.inputImages[1])
    ? detailLock : undefined;
  const detailReferences =
    job.detailReferenceImages || matchingLock?.detailReferences || [];
  const visualAudit = workflow === "tryon"
    ? `${GARMENT_VISUAL_EVIDENCE_RULE}\n【独立看图验收】先逐张看产品图与结果图，再参考下面的旧识别文字。不得把细节锁或历史任务文字当成标准答案，也不得因结果符合错误文字就放行。每条差异须写明“产品图可见什么、结果可见什么”；文字说立领而图中可见翻折领片时按图核对；背面有完整布料时不得按文字要求露背；无法区分时明确证据不足，不能给95分以上。整件数量按完整范围核对，局部裁图少拍到的结构不能算结果多画。\n对应部位说明：\n${garmentReferenceNoteEvidence(detailReferences) || "无"}`
    : "";
  const lockedFields = job.confirmedGarmentSpec ? "仅使用本次确认资料快照，不采用旧细节锁" : workflow === "pose"
    ? "以本次提交图片为准，不沿用项目后来编辑的细节锁"
    : workflow === "tryon" && job.tryonEditTask
    ? job.tryonEditTask.garmentProtectedDetails.join("；")
    : matchingLock
      ? garmentDetailFieldFacts(matchingLock).join("；")
      : "未建立对应本次产品图的结构化细节锁，以本次实际图片为准";
  const recolorReferenceCount = referenceEvidence.images.length;
  const recolorResultIndex = recolorReferenceCount + 2;
  const recolorReferenceRange =
    recolorReferenceCount === 0
      ? "无颜色参考图"
      : recolorReferenceCount === 1
      ? "第2张"
      : `第2至第${recolorReferenceCount + 1}张`;
  const activeColorwayAudit =
    workflow === "recolor" && !usesPartRecolor(color)
      ? `当前颜色款必须作为独立档案验收，不得借用上一款、默认款、底图旧色或其他颜色款的任何局部配色。${complexColorway ? "已登记的主体与每个局部色区必须逐项一致。" : "当前未启用复杂局部配色，全部可染色服装面料必须统一为主体色；任何异色领口、袖口、下摆、门襟、布质口袋盖、布质包边或装饰车线都必须判 colorMapping=false、color=false、consistent=false，绝不能因为它来自底图就放行。仅纽扣、拉链和金属件材质色不参与单色统一。"}任一部位沿用错误旧色、串色、漏色或错色，colorMapping 与 consistent 必须为 false。`
      : "";
  const partRecolorRule =
    workflow === "recolor" && usesPartRecolor(color)
      ? `这是“局部换色”结果，不是整件复色。第1张已确认姿势图是人物、姿势、背景、服装款式、结构、面料纹理和所有未改色部位颜色的唯一基准；${hasColorReference ? `${recolorReferenceRange}只用来核对下面部位的目标颜色，参考图里衣身主体色和其他部位颜色一律不是验收依据；` : ""}第${recolorResultIndex}张是待检结果。\n只允许这些部位改成目标颜色（逐项核对，缺一项或颜色明显不对都必须 colorMapping=false、consistent=false）：${color!.partRecolor!.parts.map(describePartOverride).join("；")}。\n其余全部部位必须与第1张底图颜色一致：衣身主体、领口、袖口、下摆、门襟、口袋、拼接、扣子、拉链、五金、印花。结果里衣身主体色变成了参考图的主体色或目标色，或没有列出的部位被改色、被污染、出现串色晕染，必须 regionIsolation=false、colorMapping=false、consistent=false，并在 issues 写明哪个部位被误改。同一部位只有“位置”列出的几处才应改色，其他同类部位变色也算误改。要改色的部位位置、数量、宽度、走向与第1张不同（条纹多了、少了、变宽、移位），必须 construction=false、consistent=false。人物、姿势、背景、画质、面料纹理和版型必须与第1张一致。`
      : "";
  const colorRule =
    partRecolorRule ||
    (workflow === "recolor"
      ? `这是“同款不同色”复色结果。商品类型为${job.confirmedGarmentSpec?.productType || project.productType}。第1张已确认姿势图是人物、姿势、动作、景别、构图、背景、画面样式、服装版型、结构、面料、纹理、垂感、扣子五金和全部颜色区域布局的唯一底图；${hasColorReference ? `${recolorReferenceRange}是当前颜色款参考图，${selectedMainColor ? "只负责提供明确局部配色及其位置，主体色由人工基本色锁定" : complexColorway ? "负责提供主体及明确复杂分区的真实颜色" : "只负责提供普通颜色款的主体色"}；` : "当前没有颜色参考图，仅允许按人工基本色检查简单单色复色；"}第${recolorResultIndex}张是待检结果。${hasIndependentColorReferences ? `当前只有${recolorReferenceRange}这一张生效中的新独立参考图；检查时必须把它作为唯一颜色标准，完全忽略历史独立图、SKU 级多色图、其他颜色款、旧共享裁图及旧结果。` : hasColorReference ? `当前没有独立参考图，${recolorReferenceRange}来自共享颜色参考图中的当前色款；允许按其真实可见的主体与局部配色复色，但不能据此改款。` : "当前没有任何图片颜色依据；仅允许简单单色款按人工基本色复色，复杂配色不得猜测。"}默认规则是只改颜色、不改款式。当前颜色款没有获准改变结构，口袋、条纹、拼接、包边、扣子、印花、车线、下摆、袖口、门襟和领口必须与第1张完全一致。${selectedMainColor || !hasColorReference ? `人工选定基本色“${referenceEvidence.promptColorName}”${referenceEvidence.promptHex ? `（${referenceEvidence.promptHex}）` : ""}是主体色唯一验收依据。` : `颜色名称和旧 HEX 只作标签；颜色判断必须服从本次实际传入的当前色款参考图。`}颜色映射：${colorMapText || variantColors}。${colorMapText ? `逐部位颜色验收：必须核对主体身片、罗纹、条纹和拼接是否与映射一一对应；任何关键部位颜色不一致都必须 colorMapping=false、consistent=false。` : ""}${complexColorway ? `复杂款参考观察仅用于颜色区域定位、不能授权改款：${variantDetails}。参考图面料观察：${variantMaterial}。` : "普通款不要求逐项分析边饰或五金颜色。"}实际面料类别、织法、纹理、厚薄、光泽、垂感以及扣子/五金颜色仍以第1张为准。参考图即使斜拍、悬挂、折叠或透视变形，也必须按第1张原款布局核对对应色区，不得把参考图角度、褶皱、裁切或位置偏移带入结果。${occlusionRule}必须同时检查：1）最后1张的人物、露脸状态、动作、景别、构图和背景是否与第1张一致；2）最后1张是否仍是第1张的同一个款式；3）主体色是否匹配${hasIndependentColorReferences ? "当前唯一新参考图" : hasColorReference ? "当前共享参考图中的该色款" : "人工基本色"}，允许的局部颜色是否匹配对应参考区域；4）颜色是否越界；5）面料纹理、织法、光泽、厚薄、垂感是否与第1张一致；6）拉链与拉头、扣子/按扣、铆钉、搭扣、腰袢、抽绳、褶裥、品牌标、刺绣、印字、明线和装饰车线的数量、材质、表面色、尺寸与位置是否直接继承第1张；7）领口/领座/翻领的高度、宽度、翻折、领尖、驳头与缺口是否不变；8）背景、皮肤、头发、鞋子、配饰、道具等非目标区域是否完全未改；9）服装与整张画面是否干净，没有新增灰雾、灰色薄膜、脏斑、尘点、煤灰感、霉斑感、随机颗粒、斑驳噪声、涂抹或材质糊化；10）曝光、白平衡、对比度、黑位、肤色与背景光影是否保持第1张，不存在全图压暗、去饱和、蒙灰或重新调色。任何微细节被简化、增删、移动或重画时 details=false、construction=false、consistent=false。cleanliness 只有在没有任何新增脏污或灰雾时才为 true；toneIntegrity 只有在整图色调与第1张一致时才为 true；artifactFree 只有在没有模糊、涂抹、异常噪点、断裂纹理和明显 AI 杂质时才为 true。即使目标色是灰色，也必须是干净、明确、有层次的目标灰，不能把灰色污染误判为正确颜色。任何款式变化、颜色错位、历史颜色混入、非服装区域误改、无依据补全遮挡区、人物动作或构图改变、灰雾脏感、全局色调变化或材质糊化，consistent 必须为 false。`
      : workflow === "tryon"
        ? `这是服装换装候选图。服装类型、版型、材质、面料、纹理、颜色、包边和全部设计细节完全一致是最低要求；必须与产品服装和各局部特写达到逐项视觉等价，不接受相似款、近似款或“大致一致”。【面料一比一硬门槛】必须分别比较面料类别、纱线粗细、织法/针法、编织单元尺寸与密度、纹理方向和凹凸高度、罗纹宽度、厚薄、绒感、透明度、光泽、硬挺/柔软、弹性、重量感、褶皱形成方式和垂感；任一项发生美化、磨平、简化、变粗、变细、变亮或变蓬松，都必须 material=false或texture=false、consistent=false，且不得以高总分抵消。【褶裥烫线硬门槛】逐项检查结果服装的腰部活褶/反褶、烫线中线、压痕和固定折痕：产品图里没有的，结果里出现了（常见于照搬模特参考图里原裤子或原上衣的褶裥和烫线），必须 extraDesigns=false、consistent=false；产品图里有的，数量、位置、方向缺失或改变也必须判不通过。人体和姿势自然产生的布料褶皱不算，但深浅和数量要与产品面料的厚薄和垂感相符。【边缘齿痕硬门槛】逐条比较产品图条纹、饰带、包边和拼接缝的边缘轮廓：产品图里带齿痕、锯齿、波浪、花边、蕾丝或珠边的，结果图里必须有同样形状、大小和疏密的边缘；被画成平滑直线条、实心粗线，或条数、宽度、位置改变，都必须 stripesTrimStitching=false、consistent=false，且不得以高总分抵消。模特、姿势、构图和背景差异不算服装不一致；人体贴合导致的必要透视、遮挡和自然褶皱可以变化，但不能借此改变任何商品设计事实。若产品依据中同时出现多件或多个颜色款，结果只能对应其中同一件、同一颜色款，颜色和全部细节必须来自这一件，不能跨款拼接。结构化细节锁：${lockedFields}。【扣子颜色与材质也要自己看】细节锁里写的扣子颜色可能是识别模型猜的（常见错误是把金色/银色/黑色扣子写成“与面料同色”）；必须直接对照产品图和扣子特写看扣子和五金（拉链头、扣环、铆钉）的实际颜色与材质，结果图里的扣子颜色、金属光泽与产品图不同（例如产品图是金色、结果是和衣身一样的红色），必须 buttons=false、consistent=false，并在 issues 写明“扣子颜色与产品图不一致”，同时说明细节锁文字是否写错。【数量必须自己数】细节锁是识别模型写的文字，可能数错；扣子、口袋、条纹等数量不能照抄锁里的数字，必须直接在产品图（和对应特写）里逐个数出来，再数结果图里的，两者不同就判 buttons=false、consistent=false；如果产品图里数出来的数量与细节锁文字不同，以产品图为准，并在 issues 写明“细节锁数量与产品图不一致”。【扣子表面工艺与清晰度硬门槛】数量对不等于扣子对：必须放大对比扣子特写与结果图中的扣子，逐项核对表面工艺——光面、凹凸、不规则褶皱/花瓣状凸起、刻纹、绳纹、镶嵌、宝石、镂空、包边、做旧、金属拉丝或镜面高光，以及扣子的立体厚度、边缘轮廓和反光质感；产品图是凹凸或不规则纹理的扣子、结果被画成平滑圆扣/纽扣贴片/亮片/扁平印花，或纹理方向、深浅、立体高度不同，必须 buttons=false、consistent=false，并在 issues 写明扣子表面工艺哪里不同。扣子在结果中糊成一团、看不清表面工艺、只剩模糊金色光点或无法辨认纹理时，同样判 buttons=false、consistent=false，写明“扣子细节模糊无法确认”，绝不能因为“看似数量位置正确”就判通过或写成轻微问题后放行。任何“略显模糊”“大致相同”都不算通过。重点逐项检查（细微差别也要判不一致，不能只看大体相似）：1）singleSourceGarment：是否只采用同一件、同一颜色款，且没有混入另一件的颜色、图案、面料或细节；2）是否混入参考模特原服装；3）商品类别、商品子类、版型、廓形、长度、覆盖范围、松量、裁片比例，以及领口（形状、深浅、厚度、罗纹宽度）、袖型（袖长、袖肥、袖口收口方式与收口宽度）、门襟和下摆（位置、宽度、收口方式）；4）扣子数量、相对位置、间距、大小、颜色、形状、排列和门襟方向；5）口袋数量、相对位置、开口、形状与比例；6）条纹与色块的颜色、粗细、位置、间距、数量（含下摆/袖口处条纹的宽度与位置）、包边、车线的颜色、方向、间距和位置；7）印花、刺绣、拼接的形状、比例、方向和位置；波点、圆点、格纹、满印、字母、Logo、花卉等重复图案还要逐项比较元素形状与颜色、单体尺寸（波点直径）、横纵间距、行列关系、排列节奏、密度、覆盖范围以及在领口、袖窿、袖口、门襟、侧缝、腰线、下摆处的截断和续接，任何增点、漏点、并点、缩放、漂移、重排或模糊均判 graphics=false、consistent=false；8）面料材质、织法、纹理方向与密度、厚薄、针织罗纹走向、光泽与垂感；9）左右结构是否对称一致（领口、肩线、袖长、下摆、条纹、口袋、拼接不得一边高一边低或一边宽一边窄）；10）是否新增产品图不存在的设计；11）是否丢失产品图已有设计；12）是否有错位、畸形、杂质、重复或明显AI异常。任何混款或任一可见细节错误（包括细微偏差）都必须 consistent=false，对应 checks 必须为 false，不能用较高总分抵消；只有所有可见项目均一致时才允许给95分以上。看不清或证据不足时应降低到85至94分并列入 issues 交给人工确认，不能猜测为通过。若错误只局限于扣子、口袋、条纹、包边、车线、印花、刺绣、拼接、领口、袖口、下摆或面料局部，必须在 repairTargets 中给出错误类型、具体修复说明、该错误在最后一张输出图中的归一化 boundingBox（x/y/width/height 均为0到1）和置信度；无法可靠定位则不要伪造 boundingBox。`
        : `这是三姿势流程中当前槽位的一张独立结果。人物身份必须严格锁定：结果必须是人物底图中的同一个真人，姿势改变不等于允许换人。只比较两图共同可见的人物部位；参考或结果中裁掉的头脸、发型、脚部不参与身份差异判断，禁止臆测画外五官。逐项比较可见的脸型、五官比例、眼睛、鼻子、嘴唇、下颌线、耳朵、发际线、发型、发色、肤色、皮肤特征、体型比例及非服装配饰；不得复制姿势参考图中的人物，也不得生成相似但不同的新模特。若不是同一个人，checks.person 必须为 false、consistent 必须为 false。姿势参考图是唯一姿势、景别、构图和镜头真值：逐项比较头部角度、肩线、躯干转向、骨盆、左右上臂/肘/腕/手掌、手掌接触点、左右腿/膝/踝/脚尖、站姿宽度和身体重心；同时比较全身/半身范围、裁切边界、人物占画面比例、人物位置、四周留白、相机距离、高度、俯仰角、左右机位和透视。不得左右镜像或交换左右肢体。只有所有可见关键关节点、手部接触关系、景别、裁切、构图和相机机位均与姿势参考图一致时，checks.composition 才能为 true；任何模型自行改姿势，或镜头景别仅大致相似但不一致的结果，都必须 checks.composition=false、consistent=false。服装类型、版型、裤腿松量、衣裤长度、颜色、面料材质、纹理、织法、包边配色及全部可见设计细节必须和本次模特底图一比一一致；扣子数量、位置、大小、颜色、形状、排列和门襟方向必须与模特底图一致，口袋、条纹、印花、拼接、包边、车线不得改变。${poseBackClause}${poseViewClause}【模特服装一致性】garmentFromModel 只有服装可见结构、固有色和比例均与第一张一致时为 true；产品补充图只补充模特图未展示的同款视角，不能覆盖已确认服装。逐条比较侧缝饰带、条纹、花边的圆齿/波浪轮廓、数量、宽度、间距与走向，不能将花边变成平直线；裤腰、裤腿宽松度、喇叭口、裤脚盖鞋位置不一致，必须 garmentFromModel=false、silhouette=false或stripesTrimStitching=false、consistent=false。`);
  const imageOrder =
    workflow === "recolor"
      ? `图片顺序：第1张是上一流程已确认姿势图和原款结构布局基准，${hasColorReference ? `${recolorReferenceRange}是当前唯一生效颜色参考图，` : "没有颜色参考图，"}第${recolorResultIndex}张是复色结果图。`
      : workflow === "tryon"
        ? `图片顺序：第1张是服装产品主依据；${detailReferences.map((reference, index) => `第${index + 2}张是${reference.label}`).join("；")}${detailReferences.length ? "；" : ""}最后1张是待检换装结果。产品主图决定整体结构，各特写只对对应局部提供更清晰证据。只比较商品服装，不比较人物姿势、脸、背景、构图和裁切。\n${visualAudit}`
        : (() => {
            const inputs = poseConsistencyInputs(job, "待检结果");
            const resultIndex = inputs.length;
            const personIndex = inputs.indexOf(job.sourceModelImage || job.inputImages?.[0] || inputs[0]) + 1;
            const referenceIndex = job.poseReferenceImage ? resultIndex - 1 : undefined;
            return `图片顺序：第1张是本次商品模特图，锁定已确认服装；第${personIndex}张是人物身份基准图（人物底图）；${inputs.slice(1, referenceIndex ? -2 : -1).map((_, index) => `第${index + 2}张是当次同款服装补充证据`).join("；")}；${referenceIndex ? `第${referenceIndex}张是唯一姿势参考图，决定朝向、四肢动作、景别和镜头；` : "缺少姿势参考，poseView和poseLimbs不可确认，必须consistent=false；"}第${resultIndex}张是唯一待检结果。共${resultIndex}张输入，只有最后一张是生成结果，不能评价其他两张或三组结果。服装先对照第1张，姿势严格对照本张参考图。`;
          })();
  const repairOutput =
    workflow === "tryon"
      ? `,"repairTargets":[{"type":"buttons|pockets|stripes|trim|stitching|print|embroidery|paneling|neckline|sleeve|hem|fabric|other","description":"只描述应修复的局部错误","boundingBox":{"x":0,"y":0,"width":0.1,"height":0.1},"confidence":0到1}]`
      : "";
  const countAudit = workflow === "tryon" && job.tryonEditTask?.confirmedButtonCount !== undefined
    ? `${confirmedButtonCountPrompt(job.tryonEditTask.confirmedButtonCount)}\n你只负责数最后一张结果里真正可见的纽扣，不得把标准改成AI数出的产品图数量，不得建议补成其他总数。必须额外返回顶层字段 observedButtonCount（结果里实际数到的非负整数，看不清写null）和 buttonCountFullyVisible（整条门襟是否完整可见且每颗都能辨认，boolean）。如有遮挡、不清楚或不能准确数出，不得猜测为通过。`
    : "";
  return `${countAudit}\n${imageOrder}\n【光影不作为判定依据】产品图或基准图里的窗格斜条光影、衣褶阴影、局部高光、暗角、整图偏色只是拍摄环境，不属于服装。结果图里服装的明暗、阴影和高光应当跟随结果画面自己的光线，因此“没有复制产品图的阴影和高光”不是不一致，不得因此扣分或判 material/texture/color 为 false；反过来，结果里出现了产品图光影造成的假条纹、假色块或明显偏色偏深，才算不一致。服装自身的材质光泽（哑光、亮面、金属涂层等）仍按材质严格核对。\n${colorRule}\n${activeColorwayAudit}\n已知产品细节：${known || "请完全根据原产品图判断"}。结构化细节锁：${lockedFields}。${scaleClause}${poseMatchClause}\n逐项检查版型轮廓、领口（形状/厚度/罗纹宽度/领座与驳头比例）、袖口（收口方式/宽度）肩线下摆（位置/宽度）、衣长袖长与宽松度、面料材质、织法与纹理密度方向、针织感与厚薄、条纹颜色粗细间距数量、渐变与色块布局、包边、纽扣印花、拉链与拉头、金属件表面、腰袢、抽绳、褶裥、品牌标、刺绣、明线和装饰车线、左右对称及特殊设计。任何微细节被简化、增删、移动、改色或重画都必须把 details 或 construction 判为 false；任何细微不一致都要记为差异，不得用大体相似放行。看不清时必须列入 issues 并降低分数，不能猜测。score 为服装设计一致度；复色结果的灰雾脏感、全局色调改变或新增 AI 杂质也属于严重失败；严重结构、材质、纹理、错误边色、颜色区域错位、非服装区域误改、人物动作或构图任一项错误时 consistent 必须为 false。返回 JSON：{"consistent":boolean,"score":0到100,"summary":"中文结论","issues":["具体差异"],"checks":{"singleSourceGarment":boolean,"silhouette":boolean,"material":boolean,"texture":boolean,"construction":boolean,"details":boolean,"color":boolean,"buttons":boolean,"pockets":boolean,"stripesTrimStitching":boolean,"graphics":boolean,"necklineSleeveHem":boolean,"symmetry":boolean,"extraDesigns":boolean,"missingDesigns":boolean,"colorMapping":boolean,"regionIsolation":boolean,"person":boolean,"composition":boolean${workflow === "pose" ? ',"poseView":boolean,"poseLimbs":boolean,"garmentFromModel":boolean' : ""},"occlusion":boolean,"cleanliness":boolean,"toneIntegrity":boolean,"artifactFree":boolean}${repairOutput}}`;
}
