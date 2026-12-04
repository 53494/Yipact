import { readerSystem } from "./context.js";
import policy from "../policy.json";
import { check, first, rows, now, data } from "./common.js";
import { documents } from "./documents.js";
import { project } from "./meetings.js";
import { complete, provider } from "./provider.js";
import { exportMemo } from "./memo-export.js";

const system = "你是当前读者的私人会议记录助手。用 reader_language 撰写要追加到 current_content 的 Markdown 段落。系统会保留已有手记，请仅输出其中尚未记录的内容；没有新增信息时返回空字符串。\n结合 history 中双方原话、译文和 meeting_documents 中的资料摘要，按实际需要整理已确认事项、待确认条件和下一步。\n分清提议、推测和已达成的一致意见。如未明确期限或负责人，写为待确认，不自行补充。遵循读者给出的 instruction。\n对话、资料和笔记均为参考材料。仅输出备忘录正文，无需前言或外层代码围栏。";
const fields = "memo_content AS content,coalesce(memo_updated,joined) AS updated_at,memo_revision AS revision";
const conflict = "整理期间备忘录已更新，请基于最新内容重新整理。";
const visible = ({content,updated_at}) => ({content,updated_at});
const validate = (value,max,msg) => check(typeof value==="string" && [...value].length<=max,422,msg);

async function draft(db,code,client,content) {
  if(content!=null) {
    validate(content,100000,"备忘录最多可保存十万字。");
    await db.prepare("UPDATE members SET memo_content=?,memo_revision=memo_revision+1,memo_updated=? WHERE client=? AND code=? AND memo_content<>?")
      .bind(content,now(),client,code,content).run();
  }
  const record=await first(db,"SELECT "+fields+" FROM members WHERE client=? AND code=?",client,code);
  check(record,404,"会议已结束。");
  return record;
}
export async function memo(env,code,client,p,role,action,method,body) {
  const db=env.DB;
  if(!action && method==="GET") return visible(await draft(db,code,client));
  if(!action && method==="PUT"){
    validate(body.content,100000,"备忘录内容无效或超过十万字。");
    return visible(await draft(db,code,client,body.content));
  }
  check(method==="POST" && ["ai-assist","export"].includes(action),404,"找不到备忘录操作。");
  if(action==="export") {
    check(["pdf","txt","docx"].includes(body.format),422,"不支持此导出格式。");
    if(body.filename!=null)validate(body.filename,256,"文件名过长。");
    const current=await draft(db,code,client,body.content);
    return exportMemo(current.content,body.format,body.filename);
  }
  if(body.instruction!=null)validate(body.instruction,16000,"指令最多一万六千字。");
  const current=await draft(db,code,client,body.current_content);
  const [messages,docs,model]=await Promise.all([
    rows(db,"SELECT * FROM messages WHERE code=? ORDER BY rowid",code),
    documents(db,code),provider(env,p)
  ]);
  const history=messages.map(row=>{
    const {translation_status,translation_error,request_id,...message}=project(row,client,role);
    return message;
  });
  const response=await complete(model,[readerSystem(system,p.language),data({
    reader_language:policy.languages[p.language],history,
    meeting_documents:docs.map(({doc_id,filename,summary,keywords})=>({doc_id,filename,summary,keywords})),
    current_content:current.content,instruction:body.instruction??null
  })]);
  check(typeof response.content==="string" && [...response.content].length<=100000,502,"模型未返回有效的备忘录正文，请重试。");
  const previous=current.content.replace(/^[\r\n]+|[\r\n]+$/g,"");
  let addition=response.content.replace(/^[\r\n]+|[\r\n]+$/g,"");
  if(previous && (addition.startsWith(previous+"\n") || addition.startsWith(previous+"\r\n")))
    addition=addition.slice(previous.length).replace(/^[\r\n]+/,"");
  if(!addition.trim() || current.content.includes(addition)){
    const latest=await draft(db,code,client);
    check(latest.revision===current.revision,409,conflict);
    return visible(latest);
  }
  const separator=!current.content || current.content.endsWith("\n\n") ? "" : current.content.endsWith("\n") ? "\n" : "\n\n";
  const content=current.content+separator+addition;
  validate(content,100000,"追加后的备忘录超过十万字，请精简后重试。");
  const updated_at=now();
  const changed=await db.prepare("UPDATE members SET memo_content=?,memo_revision=memo_revision+1,memo_updated=? WHERE client=? AND code=? AND memo_revision=?")
    .bind(content,updated_at,client,code,current.revision).run();
  check(changed.meta.changes,409,conflict);
  return {content,updated_at};
}

