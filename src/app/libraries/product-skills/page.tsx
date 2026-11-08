import ProductSkillManager from "@/components/ProductSkillManager";
import {listProductSkills} from "@/lib/product-skills";

export const dynamic="force-dynamic";

export default async function ProductSkillsPage(){
  const skills=await listProductSkills();
  return <><header className="page-head"><div><div className="eyebrow">Product skills</div><h1>选品与产品 Skill</h1><p>根据商品图查找 SHEIN 高销量姿势参考，并管理商品识别与服装设计守护规则模板。</p></div></header><ProductSkillManager initialSkills={skills}/></>;
}
