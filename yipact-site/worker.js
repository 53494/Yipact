import policy from "./policy.json";
import { ClientError, check, first, rows, run, uuid } from "./lib/common.js";
import { profile, publicProfile, provider, saveProvider } from "./lib/provider.js";
import { active, changeLanguage, codeOf, create, info, join, lang, project, requireMember, send, snapshot } from "./lib/meetings.js";
import { documents, documentView, upload } from "./lib/documents.js";
import { originalFile } from "./lib/document-assets.js";
import { saveFeedback } from "./lib/feedback.js";
import { memo } from "./lib/memo.js";
import { processNext, side } from "./lib/agent.js";
import { serveFromBackend } from "./lib/server-origin.js";
const reply=(value,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
async function json(req) {
  try{const b=await req.json();if(b&&typeof b==="object"&&!Array.isArray(b))return b;}catch{}
  throw new ClientError(422,"请求参数格式无效。");
}
async function route(req,env,path) {
  const db=env.DB,method=req.method;
  const key=req.headers.get("X-Client-Id");check(uuid(key),400,"请提供有效的客户端标识。");
  const client=key.toLowerCase();
  if(path==="/api/feedback"&&method==="POST")return reply(await saveFeedback(db,client,await json(req)),201);
  const p=await profile(env,client);
  if(path==="/api/bootstrap"&&method==="GET"){const room=await active(db,client);return {client_id:client,languages:policy.languages,profile:await publicProfile(env,p),active_meeting:room?info(room):null};}
  if(path==="/api/client/language"&&method==="PUT"){
    const language=lang((await json(req)).language,p.language);
    await changeLanguage(db,client,language).run();return publicProfile(env,{...p,language});
  }
  if(path==="/api/client/llm"&&method==="PUT")return saveProvider(env,client,p,await json(req));
  if(path==="/api/documents/upload"&&method==="POST"){
    check(Number(req.headers.get("Content-Length")||0)<11*1024*1024,413,"每个文件最多 10 MB。","file_size");
    const form=await req.formData(),code=form.get("meeting_code")?codeOf(form.get("meeting_code")):null;
    if(code)await requireMember(db,code,client);
    return upload(db,client,code,form.get("file"),await provider(env,p), path => {
      const asset = STATIC_ASSETS[path];
      if (!asset) throw new Error("Missing bundled PDF font resource");
      return Uint8Array.from(atob(asset[1]), c => c.charCodeAt(0));
    });
  }
  if(path.startsWith("/api/documents/")&&method==="DELETE"){
    const id=path.split("/")[3],doc=await first(db,"SELECT owner FROM docs WHERE id=?",id);
    check(doc,404,"找不到文件。");check(doc.owner===client,403,"只有上传者可以删除资料。");
    await run(db,"DELETE FROM docs WHERE id=? AND owner=?",id,client);return {deleted:true,doc_id:id};
  }
  if(path==="/api/meetings"&&method==="POST")return create(db,client,p,await json(req));
  if(path==="/api/meetings/join"&&method==="POST")return join(db,client,p,await json(req));
  const [,api,group,rawCode,action="",id="",sub=""]=path.split("/");
  check(api==="api"&&["meetings","sessions"].includes(group)&&rawCode,404,"找不到请求的资源。");
  const code=codeOf(rawCode),{role}=await requireMember(db,code,client);
  if(group==="meetings"){
    if(method==="GET"&&!action){
      const t=Date.now();
      await run(db,"UPDATE members SET seen=? WHERE client=? AND code=? AND seen<?",t,client,code,t-12000);
      return snapshot(db,code,client);
    }
    if(action==="documents"&&method==="GET"){
      if(id&&sub==="content")return documentView(db,code,id);
      if(id&&sub==="original")return originalFile(db,code,id);
      if(!id)return {documents:await documents(db,code)};
    }
    if(action==="leave"&&method==="POST"){await run(db,"DELETE FROM rooms WHERE code=?",code);return {left:true,code};}
  }else{
    if(action==="process"&&method==="POST")return processNext(env,code);
    if(action==="memo")return memo(env,code,client,p,role,id,method,method==="GET"?{}:await json(req));
    if(action==="messages"&&method==="POST"){
      if(!id){const b=await json(req);check(uuid(b.request_id),422,"消息请求编号无效。");return send(db,code,client,p,role,b);}
      if(sub==="retry"){
        await run(db,"UPDATE messages SET target=COALESCE((SELECT p.language FROM members m JOIN profiles p ON p.client=m.client WHERE m.code=messages.code AND m.client<>messages.sender),target),status='translating',error=NULL,lease=0 WHERE code=? AND id=? AND status='failed'",code,id);
        const row=await first(db,"SELECT * FROM messages WHERE code=? AND id=?",code,id);check(row,404,"找不到消息。");return {message:project(row,client,role)};
      }
    }
    if(action==="side"&&(method==="POST"||(method==="DELETE"&&id)))return side(env,code,client,p,role,id,method,method==="POST"?await json(req):{});
  }
  throw new ClientError(404,"找不到请求的资源。");
}
export default {async fetch(request,env){
  if(env.YIPACT_BACKEND_ORIGIN) return serveFromBackend(request,env.YIPACT_BACKEND_ORIGIN);
  const path=new URL(request.url).pathname;
  if(path==="/api/auth/me" && request.method==="GET") return reply({user:null});
  if(path.startsWith("/api/auth/") || path==="/api/meetings/history" || /^\/api\/meetings\/[^/]+\/continue$/.test(path)){
    return reply({code:"accounts_unavailable",detail:"本站尚未连接账号与会议存档服务器。"},503);
  }
  if(!path.startsWith("/api/")){
    const assetPath = path === "/" ? "/showcase.html" : path === "/app" || path === "/app/" ? "/index.html" : path;
    const a=Object.hasOwn(STATIC_ASSETS,assetPath)?STATIC_ASSETS[assetPath]:null;
    if(!a||!["GET","HEAD"].includes(request.method))return new Response("Not found",{status:404});
    const body = request.method === "HEAD" ? null : a[2] === "base64"
      ? Uint8Array.from(atob(a[1]), c => c.charCodeAt(0)) : a[1];
    return new Response(body,{headers:{"Content-Type":a[0],"Cache-Control":"no-cache","X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin"}});
  }
  try{const result=await route(request,env,path);return result instanceof Response?result:reply(result);}catch(e){
    if(e instanceof ClientError)return reply({code:e.code,detail:e.message},e.status);
    console.error("Yipact request failed",request.method,path.replace(/[a-f0-9-]{8,}/gi,"[id]"),e?.name||"Error",String(e?.message||"").replace(/:.+$/s,"").slice(0,120));
    return reply({detail:"服务暂时不可用，请稍后重试。"},500);
  }
}};

