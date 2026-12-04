import { check, clean, ClientError, first, run } from "./common.js";
export const defaults = env => ({base_url:"https://api.deepseek.com",model:"deepseek-flash",api_key:env.DEEPSEEK_API_KEY||""});
const base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const bytes = str => Uint8Array.from(atob(str),c=>c.charCodeAt(0));
async function cipherKey(env) { return crypto.subtle.importKey("raw",bytes(env.PROFILE_ENCRYPTION_KEY),"AES-GCM",false,["encrypt","decrypt"]); }
async function custom(env,encoded) {
  const [iv,blob]=encoded.split(".");
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes(iv)},await cipherKey(env),bytes(blob))));
}
export async function profile(env,client) {
  return (await first(env.DB,"SELECT language,provider FROM profiles WHERE client=?",client)) || {language:"zh",provider:null};
}
export async function provider(env,p) { return p.provider ? custom(env,p.provider) : defaults(env); }
export async function publicProfile(env,p) {
  const {base_url,model,api_key}=await provider(env,p);
  return {language:p.language,display_name:"我",llm:{base_url,model,has_key:!!api_key,configured:!!model,using_default:!p.provider}};
}
export async function saveProvider(env,client,p,input) {
  let encoded=null;
  if (input.use_default !== true) {
    let u;
    try { u=new URL(clean(input.base_url,2048)); } catch { throw new ClientError(422,"请输入有效的 HTTPS 模型地址。","model_config"); }
    check(u.protocol==="https:" && !u.username && !u.password && !u.search && !u.hash,422,"线上模型接口须使用 HTTPS 地址。","model_config");
    const base_url=u.href.replace(/\/+$/,"").replace(/\/chat\/completions$/,"");
    const model=clean(input.model,256);
    const previous=await provider(env,p);
    const api_key=input.api_key ?? (previous.base_url===base_url ? previous.api_key : "");
    check(typeof api_key==="string" && /^[\x21-\x7e]{0,8192}$/.test(api_key),422,"模型密钥格式无效。","model_config");
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const blob=await crypto.subtle.encrypt({name:"AES-GCM",iv},await cipherKey(env),new TextEncoder().encode(JSON.stringify({base_url,model,api_key})));
    encoded=base64(iv)+"."+base64(blob);
  }
  await run(env.DB,"INSERT INTO profiles(client,provider) VALUES(?,?) ON CONFLICT(client) DO UPDATE SET provider=excluded.provider",client,encoded);
  return publicProfile(env,{...p,provider:encoded});
}
export async function complete(p,messages,tools,timeout=60000) {
  const body={model:p.model,messages,stream:false};
  if(tools) body.tools=tools;
  if(p.model==="deepseek-flash" && new URL(p.base_url).hostname==="api.deepseek.com") body.thinking={type:"disabled"};
  const headers={"Content-Type":"application/json"};
  if(p.api_key) headers.Authorization="Bearer "+p.api_key;
  let response;
  try { response=await fetch(p.base_url+"/chat/completions",{method:"POST",headers,body:JSON.stringify(body),redirect:"manual",signal:AbortSignal.timeout(timeout)}); }
  catch { throw new ClientError(502,"无法连接模型服务或响应超时，请稍后重试。"); }
  check(response.status<300 || response.status>=400,502,"模型接口返回重定向，请在模型配置中填写最终的 HTTPS 接口地址。");
  check(response.ok,502,"模型服务返回 HTTP "+response.status+"，请检查模型设置或额度。");
  const result=await response.json(), choice=result.choices?.[0];
  check(choice?.message && choice.finish_reason!=="length",502,"模型响应不完整，请重试。");
  return choice.message;
}

