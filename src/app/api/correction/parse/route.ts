import {NextResponse} from "next/server";
import {z} from "zod";
import {refineCorrectionRequest} from "@/lib/ai/correction-refine";
import {correctionCommandIssue} from "@/lib/correction-command";

const schema=z.object({command:z.string().trim().min(1).max(800)});
export async function POST(request:Request){
  try{const command=schema.parse(await request.json()).command,issue=correctionCommandIssue(command);if(issue)return NextResponse.json({error:issue},{status:422});return NextResponse.json({plan:await refineCorrectionRequest(command)});}
  catch(error){return NextResponse.json({error:error instanceof Error?error.message:"咒语解析失败"},{status:400});}
}
