import { readerSystem } from "./context.js";
import policy from "../policy.json";
import { check, clean, data, first, rows, run, ClientError } from "./common.js";
import { complete, profile, provider } from "./provider.js";
import { documents } from "./documents.js";
import { translate } from "./translation.js";
import { project } from "./meetings.js";
const readerFields = ["id","created_at","is_mine","sender_role","source_lang","target_lang","original","translation","segments","refs","insights"];
const reader = message => Object.fromEntries(readerFields.filter(key=>key in message).map(key=>[key,message[key]]));
async function overview(db,code){return (await documents(db,code)).map(({doc_id,filename,summary,keywords})=>({doc_id,filename,summary,keywords}));}
// A foreground request holds the Worker alive for model inference. A lease recovers a disconnected request.
export async function processNext(env,code) {
  const db=env.DB;
  const row=await first(db,"SELECT rowid AS position,* FROM messages WHERE code=? AND status='translating' ORDER BY rowid LIMIT 1",code);
  if(!row||row.lease>Date.now())return {processed:false};
  const lease=Date.now()+6*60*1000;
  const claim=await run(db,"UPDATE messages SET lease=? WHERE id=? AND status='translating' AND lease=?",lease,row.id,row.lease);
  if(!claim.meta.changes)return {processed:false};
  try{
    const peer=await first(db,"SELECT client,role FROM members WHERE code=? AND client<>?",code,row.sender);check(peer,404,"会议已结束。");
    const history=(await rows(db,"SELECT * FROM (SELECT rowid AS position,* FROM messages WHERE code=? AND rowid<? ORDER BY rowid DESC LIMIT 12) AS recent ORDER BY position",code,row.position)).map(m=>reader(project(m,peer.client,peer.role)));
    const p=await provider(env,await profile(env,peer.client));
    const {segments,insights}=await translate(db,code,p,history,reader(project(row,peer.client,peer.role)),await overview(db,code));
    await run(db,"UPDATE messages SET segments=?,insights=?,status='ready',error=NULL,lease=0 WHERE id=? AND lease=?",JSON.stringify(segments),JSON.stringify(insights),row.id,lease);
  }catch(e){
    await run(db,"UPDATE messages SET status='failed',error=?,lease=0 WHERE id=? AND lease=?",e instanceof ClientError?e.message:"翻译失败，请稍后重试。",row.id,lease);
  }
  return {processed:true};
}
export async function side(env,code,client,p,role,id,method,b) {
  const db=env.DB;
  let input,revision=0;
  if(id){
    const thread=await first(db,"SELECT conversation,revision FROM sides WHERE id=? AND owner=? AND code=?",id,client,code);
    check(thread,404,"找不到这段追问。");
    if(method==="DELETE"){await run(db,"DELETE FROM sides WHERE id=? AND owner=? AND code=?",id,client,code);return {closed:true};}
    input=JSON.parse(thread.conversation);
    // A private thread can outlive the reading language in its original snapshot.
    input[0]=readerSystem(policy.side,p.language);
    input[1]=data({...JSON.parse(input[1].content),reader_language:policy.languages[p.language]});
    revision=thread.revision;
    input.push({role:"user",content:clean(b.text)});
  }else{
    const history=(await rows(db,"SELECT * FROM messages WHERE code=? ORDER BY rowid",code)).map(m=>reader(project(m,client,role)));
    const message=history.find(m=>m.id===b.message_id);check(message,404,"找不到消息。");
    check(["original","translation"].includes(b.view)&&typeof b.selection==="string"&&b.selection.trim()&&b.selection.length<=16000,422,"请选择消息中的文字。");
    const value=message[b.view],start=b.selection_start;
    check(value.includes(b.selection)&&(start==null||(Number.isInteger(start)&&start>=0&&[...value].slice(start).join("").startsWith(b.selection))),422,"选区与当前消息不一致。");
    input=[readerSystem(policy.side,p.language),data({reader_language:policy.languages[p.language],history,meeting_documents:await overview(db,code),selected_message:message,selected_view:b.view,selection:b.selection,selection_start:start??null})];
  }
  const result=await complete(await provider(env,p),input);check(typeof result.content==="string"&&result.content.trim(),502,"模型未返回可显示的解释，请重试。");
  const reply=result.content.trim();input.push({role:"assistant",content:reply});
  if(id){const changed=await run(db,"UPDATE sides SET conversation=?,revision=revision+1 WHERE id=? AND revision=?",JSON.stringify(input),id,revision);check(changed.meta.changes,409,"这段追问已更新，请重试。");}
  else{id=crypto.randomUUID();await run(db,"INSERT INTO sides(id,code,owner,conversation) VALUES(?,?,?,?)",id,code,client,JSON.stringify(input));}
  return {side_id:id,reply};
}

