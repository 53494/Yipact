import policy from "../policy.json";
import { clean, data, ClientError } from "./common.js";
import { complete } from "./provider.js";
import { search, enrichRef } from "./documents.js";
import { context, sharedAcronym, readerSystem } from "./context.js";

const documentMention=/报价|附件|报价单|文件|会前资料|合同中|上次的.{0,10}条款|原单价|之前的价格|\b(quot(?:e|ed|ation)|attached|attachment|document|price sheet|previous terms|agreed terms)\b|devis|pièce jointe|cotización|angebot|見積|添付|견적|첨부|عرض السعر/i;
const figures=s=>s.match(/\d+(?:[.,]\d+)*/g)||[];
const compact=s=>s.trim().replace(/\s+/g," ");
function requireFormat(condition,message){if(!condition)throw new TypeError(message||"");}
function stringInsight(v){
  if(v==null)return null;
  requireFormat(typeof v==="string");
  const value=v.trim();return ["","none","null","无","n/a","暂无"].includes(value.toLowerCase())?null:value;
}
function parseInsights(v){
  requireFormat(v && typeof v==="object"&&!Array.isArray(v));
  let q=v.suggested_questions;
  if(!Array.isArray(q)){requireFormat(stringInsight(q)===null);q=[];}
  const result={subtext:stringInsight(v.subtext),risk:stringInsight(v.risk),uncertainty:stringInsight(v.uncertainty),suggested_questions:q.map(stringInsight).filter(Boolean).slice(0,3)};
  return result;
}
function checkAnnotationLanguage(values,target) {
  const nativeScript = {ja: /[ぁ-ヿ]/u, ko: /[가-힣]/u, ar: /[ء-ي]/u}[target];
  for (const value of values) {
    const text = (value || "").replace(/[“「"][^”」"]{1,40}[”」"]/g, "");
    const han = (text.match(/[\u3400-\u9fff]/g) || []).length;
    const words = (text.match(/[A-Za-z]{2,}/g) || []).length;
    const wrong = ["en","fr","es","de"].includes(target) && han >= 8 && han > words * 2
      || ["zh","zh-Hant","yue"].includes(target) && words >= 8 && han < 2
      || nativeScript && !nativeScript.test(text) && (words >= 8 || (target !== "ja" && han >= 12));
    requireFormat(!wrong,"请以 target_lang="+target+" 重写每个 note 和全部 insights，保留译文内容与真实引用。");
  }
}
function format(segments,original,target){
  const single=!/[\r\n]/.test(original), spaced=!["zh","zh-Hant","yue","ja"].includes(target);
  const out=[];let prev="";
  for(const s of segments){
    let text=s.text;
    if(single&&/[\r\n]/.test(text))text=text.replace(/[^\S\r\n]*[\r\n]\s*/g,spaced?" ":"").replace(/ +(?=[,.!?;:，。！？；：])/g,"");
    if(!text)continue;
    const last=out.at(-1);
    if(last&&single&&/^[,.，。]/.test(s.text.trimStart())&&/[\r\n]$/.test(prev))last.text=last.text.trimEnd();
    if(last&&spaced){
      const left=last.text.match(/[A-Za-z]+$/)?.[0],right=text.match(/^[A-Za-z]+/)?.[0];
      if(left&&right&&!original.toLowerCase().includes((left+right).toLowerCase()))text=" "+text;
    }
    out.push({...s,text});prev=s.text;
  }
  return out.filter(s=>s.text);
}
async function findRefs(db,code,q,k,original,docs,must){
  let matches=await search(db,code,q,k);
  if(matches.length || !must)return matches;
  if(q!==original)matches=await search(db,code,original,k);
  if(!matches.length){
    const query=(q+" "+original).toLowerCase(), doc=docs.find(d=>query.includes(d.filename.toLowerCase())) || (docs.length===1?docs[0]:null);
    const hint=doc?.keywords.slice(0,8).join(" ") || doc?.summary.slice(0,160);
    if(hint)matches=await search(db,code,hint,k);
  }
  return matches;
}
function repeatsFacts(notes,source,refs) {
  const evidence=refs.map(r=>r.excerpt).join("\n"),original=new Set(figures(source)),known=new Set(figures(evidence));
  return figures(notes).some(n=>!original.has(n)&&known.has(n))||Array.from(notes.matchAll(/[“「"]([^”」"]{4,})[”」"]/g)).some(m=>evidence.includes(m[1])&&!source.includes(m[1]));
}
export async function translate(db,code,p,history,current,docs) {
  const original=current.original,target=current.target_lang;
  const mustSearch=docs.length>0&&documentMention.test(original),allowed=new Map();
  const input=[readerSystem(policy.interpreter,target),data(context(history,current,docs))];
  let searched=false,remindedCitation=false,remindedTerm=false,repairs=0;
  for(let i=0;i<5;i++){
    const force=mustSearch&&!searched;
    const reply=await complete(p,input,force?[policy.search]:docs.length?[policy.submit,policy.search]:[policy.submit]);
    try{
      requireFormat(reply.tool_calls?.length===1);
      const call=reply.tool_calls[0],args=JSON.parse(call.function.arguments);
      if(call.function.name==="search_meeting_docs"&&docs.length){
        const q=clean(args.query,256),k=args.top_k??3;
        requireFormat(call.id&&Number.isInteger(k)&&k>=1&&k<=5);
        const matches=await findRefs(db,code,q,k,original,docs,mustSearch);
        const results=matches.map(({doc_id,filename,chunk_id,excerpt})=>({doc_id,filename,chunk_id,excerpt}));
        for(const ref of results)allowed.set(JSON.stringify([ref.doc_id,ref.chunk_id]),ref);
        input.push({...reply,role:"assistant"},{role:"tool",tool_call_id:call.id,content:JSON.stringify(results)});searched=true;
        continue;
      }
      requireFormat(call.function.name==="submit_translation");
      requireFormat(!force,"当前原话明确援引资料。请先调用 search_meeting_docs 查询相关条款，不要依据摘要直接交付。");
      requireFormat(Array.isArray(args.segments)&&args.segments.length&&args.segments.length<=1024);
      const insights=parseInsights(args.insights??{}),used=new Map(),segments=[];
      for(const s of args.segments){
        requireFormat(typeof s.text==="string"&&s.text.length>0&&s.text.length<=32000 && (s.note==null||typeof s.note==="string"&&s.note.length<=4000));
        const note=s.note?.trim()||null,refs=s.refs??[];let kind=s.kind??"plain";
        requireFormat(["plain","phrase","term","doc_ref"].includes(kind)&&Array.isArray(refs)&&refs.length<=24);
        if(refs.length)kind="doc_ref";else if(kind==="plain"&&note)kind="phrase";
        requireFormat(kind!=="doc_ref"||refs.length);
        const cited=[];
        for(const r of refs){
          const source=allowed.get(JSON.stringify([r.doc_id,r.chunk_id]));
          requireFormat(source&&source.filename===r.filename&&typeof r.excerpt==="string"&&r.excerpt.trim()&&compact(source.excerpt).includes(compact(r.excerpt)));
          const key=JSON.stringify([r.doc_id,r.chunk_id,r.excerpt]);
          if(!used.has(key))used.set(key,await enrichRef(db,code,{...source,excerpt:r.excerpt}));
          cited.push(used.get(key));
        }
        segments.push({text:s.text,kind,note,refs:cited});
      }
      checkAnnotationLanguage([insights.subtext, insights.risk, insights.uncertainty,
        ...insights.suggested_questions, ...segments.map(segment => segment.note)], target);
      const text=segments.map(s=>s.text).join("");requireFormat(text.trim());
      const citedLength=segments.reduce((n,s)=>n+(s.refs.length?s.text.trim().length:0),0);
      requireFormat(!(mustSearch&&citedLength>12&&citedLength>text.trim().length*0.75),"引用覆盖了几乎整句。请只把能指向文件的最短词组标为 doc_ref，其余保持普通文本。");
      if(used.size){
        const sourceNums=new Set(figures(original));
        const docNums=new Set([...used.values()].flatMap(r=>figures(r.excerpt)).filter(n=>!sourceNums.has(n)));
        const asides=text.match(/[（(][^）)]*[）)]|(?:资料显示|报价单列明|according to|document states)[^。!?]*/gi)||[];
        requireFormat(!asides.some(a=>figures(a).some(n=>docNums.has(n))),"译文多出了资料里的解释或数字。请删除新增的解释，将资料内容只放入 note、refs 或 insights。");
      }
      if(!remindedTerm&&segments.every(s=>s.kind==="plain")&&insights.subtext&&insights.risk&&insights.uncertainty&&insights.suggested_questions.length){
        const term=sharedAcronym(original,text);
        if(term){remindedTerm=true;requireFormat(false,"请把译文中出现的专业术语 "+term+" 单独标为 term 并附简释，保留全部译文和备注。");}
      }
      if(mustSearch&&allowed.size&&!used.size){
        const notes=[...segments.map(s=>s.note),insights.risk,insights.subtext,insights.uncertainty,...insights.suggested_questions].filter(Boolean).join(" ");
        if(!remindedCitation||repeatsFacts(notes,original,[...allowed.values()])){
          remindedCitation=true;requireFormat(false,"请核对资料适用性。使用文件条件、数字或摘录时给译文对应短语挂本次检索的 doc_ref；若无依据请移除无依据的事实，再说明待确认条件。");
        }
      }
      return {segments:format(segments,original,target),insights};
    }catch(e){
      if(!(e instanceof TypeError||e instanceof SyntaxError||e instanceof ClientError&&e.status===422))throw e;
      if(++repairs>3)break;
      input.push(data({feedback:e instanceof TypeError && e.message && !/Cannot |undefined|null is not/.test(e.message)?e.message:"请每轮调用一个工具。提交非空 segments 与 insights，使用定义的 kind。doc_ref 必须附本次检索到的 ref 和原文摘录。",rejected_output:reply.tool_calls||reply.content}));
    }
  }
  throw new ClientError(502,"模型未能按格式提交译文，请重试。");
}
