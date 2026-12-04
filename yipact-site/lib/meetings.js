import { check, clean, stmt, rows, first, run, now } from "./common.js";
import { documents } from "./documents.js";
import policy from "../policy.json";
export function lang(value, fallback) {
  const selected=value??fallback;
  check(Object.hasOwn(policy.languages,selected),422,"不支持此语言。"); return selected;
}
export const changeLanguage=(db,client,language)=>stmt(db,"INSERT INTO profiles(client,language) VALUES(?,?) ON CONFLICT(client) DO UPDATE SET language=excluded.language",client,language);
export function codeOf(value) {
  const code=String(value??"").replace(/[-\s]/g,"");check(/^\d{9}$/.test(code),422,"请输入 9 位会议码。");return code;
}
export async function requireMember(db,code,client) {
  const member=await first(db,"SELECT role FROM members WHERE code=? AND client=?",code,client);
  if(!member){check(await first(db,"SELECT 1 FROM rooms WHERE code=?",code),404,"会议不存在或已结束。","meeting_missing");check(false,403,"仅会议成员可访问。");}
  return member;
}
export async function active(db,client) {
  return first(db,"SELECT m.code,m.role,(SELECT count(*) FROM members WHERE code=m.code) AS n FROM members m WHERE m.client=?",client);
}
export const info=r=>({code:r.code,formatted_code:r.code.replace(/(\d{3})(\d{3})(\d{3})/,"$1-$2-$3"),role:r.role,status:r.n===2?"active":"waiting"});
export function project(row,client,role) {
  const mine=row.sender===client, segments=mine?[]:JSON.parse(row.segments||"[]");
  const refs=new Map();for(const part of segments)for(const ref of part.refs||[])refs.set(JSON.stringify([ref.doc_id,ref.chunk_id,ref.excerpt]),ref);
  const insights=mine||row.status!=="ready"?null:JSON.parse(row.insights||"null");
  return {id:row.id,request_id:row.req,is_mine:mine,sender_role:mine?role:(role==="host"?"guest":"host"),source_lang:row.source,target_lang:row.target,original:row.original,created_at:row.created,translation_status:row.status,translation_error:row.error,segments,insights,translation:segments.map(s=>s.text).join(""),refs:[...refs.values()]};
}
export async function snapshot(db,code,client) {
  const [room,participants,docs,messages]=await Promise.all([first(db,"SELECT title FROM rooms WHERE code=?",code),
    rows(db,"SELECT m.client,m.role,m.joined,m.seen,p.language, CASE WHEN m.client=? THEN m.memo_content END AS memo_content, m.memo_updated FROM members m JOIN profiles p ON p.client=m.client WHERE m.code=?",client,code),
    documents(db,code),rows(db,"SELECT * FROM messages WHERE code=? ORDER BY rowid",code)]);
  check(room,404,"会议不存在或已结束。","meeting_missing");
  const me=participants.find(p=>p.client===client),peer=participants.find(p=>p!==me);
  check(me,403,"仅会议成员可访问。");
  const person=p=>({role:p.role,language:p.language,joined_at:p.joined,online:Date.now()-p.seen<45000});
  return {...info({code,n:participants.length,role:me.role}),title:room.title,me:person(me),peer:peer?person(peer):null,documents:docs,messages:messages.map(m=>project(m,client,me.role)),memo:{content:me.memo_content,updated_at:me.memo_updated||me.joined}};
}
export async function create(db,client,p,b) {
  check(!(await active(db,client)),409,"请先离开当前会议。","meeting_active");
  const title=b.title==null?"":clean(b.title,256),language=lang(b.language,p.language);
  check(b.doc_ids==null||Array.isArray(b.doc_ids),422,"资料列表格式无效。");
  const ids=[...new Set(b.doc_ids||[])]; check(ids.length<=100,422,"一次最多选择 100 份资料。");
  const filter="owner=? AND code IS NULL AND id IN (SELECT value FROM json_each(?))";
  const args=[client,JSON.stringify(ids)];
  check((await first(db,"SELECT count(*) AS n FROM docs WHERE "+filter,...args)).n===ids.length,403,"部分资料不可用，请重新选择。");
  for(let attempt=0;attempt<4;attempt++){
    const code=String(100000000+crypto.getRandomValues(new Uint32Array(1))[0]%900000000);
    try{
      await db.batch([stmt(db,"INSERT INTO rooms(code,title) SELECT ?,? WHERE (SELECT count(*) FROM docs WHERE "+filter+")=?",code,title,...args,ids.length),
        changeLanguage(db,client,language),stmt(db,"INSERT INTO members(client,code,role,joined,seen) VALUES(?,?,'host',?,?)",client,code,now(),Date.now()),
        stmt(db,"UPDATE docs SET code=? WHERE "+filter,code,...args)]);
      return snapshot(db,code,client);
    }catch(e){if(/rooms\.code/.test(String(e)))continue;if(/constraint/i.test(String(e)))check(false,409,"会议或资料状态已改变，请重试。");throw e;}
  }
  check(false,503,"暂时无法创建会议，请重试。");
}
export async function join(db,client,p,b) {
  const code=codeOf(b.code);check(await first(db,"SELECT 1 FROM rooms WHERE code=?",code),404,"会议不存在或已结束。","meeting_missing");
  const old=await active(db,client);if(old?.code===code)return snapshot(db,code,client);
  check(!old,409,"请先离开当前会议。","meeting_active");const language=lang(b.language,p.language);
  try{
    await db.batch([changeLanguage(db,client,language),stmt(db,"INSERT INTO members(client,code,role,joined,seen) VALUES(?,?,'guest',?,?)",client,code,now(),Date.now()),
      stmt(db,"UPDATE messages SET target=?,status='translating' WHERE code=? AND status='pending'",language,code)]);
  }catch(e){if(/constraint/i.test(String(e))){if((await active(db,client))?.code===code)return snapshot(db,code,client);check(false,409,"会议已满或已结束。","meeting_full");}throw e;}
  return snapshot(db,code,client);
}
export async function send(db,code,client,p,role,b) {
  const original=clean(b.text);const id=crypto.randomUUID();
  await run(db,"INSERT INTO messages(id,code,req,sender,source,target,original,created,status) SELECT ?,?,?,?,?,p.language,?,?,CASE WHEN p.language IS NULL THEN 'pending' ELSE 'translating' END FROM (SELECT 1) singleton LEFT JOIN members m ON m.code=? AND m.client<>? LEFT JOIN profiles p ON p.client=m.client WHERE EXISTS(SELECT 1 FROM members WHERE client=? AND code=?) ON CONFLICT(code,sender,req) DO NOTHING",
    id,code,b.request_id,client,p.language,original,now(),code,client,client,code);
  const row=await first(db,"SELECT * FROM messages WHERE code=? AND sender=? AND req=?",code,client,b.request_id);
  check(row,404,"会议已结束。");check(row.original===original,409,"请求编号已用于其他消息。");return {message:project(row,client,role)};
}

