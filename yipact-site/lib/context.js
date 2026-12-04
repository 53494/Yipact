import corpus from "./trade-context.json";
import policy from "../policy.json";
import readerInstructions from "./reader-languages.json";

export function readerSystem(prompt, language) {
  return { role: "system", content: prompt + '\n<reader_language code="' + language + '">' + readerInstructions[language] + "</reader_language>" };
}

const normalize = value => value.normalize("NFKC").toLowerCase();
const stop = new Set("the we can an a are is it to you our of for will your be on in at with and from how which".split(" "));
function pattern(term) {
  const value=normalize(term);
  const escape = [...value].map(c => "\\^$.|?*+()[]{}".includes(c) ? "\\"+c : c).join("");
  return new RegExp((/^[a-z0-9]/.test(value)?"(?<![a-z0-9])":"")+escape+(/[a-z0-9]$/.test(value)?"(?![a-z0-9])":""));
}
const entries=corpus.knowledge.map(entry=>({entry,aliases:entry.terms.map(term=>({term,re:pattern(term)}))}));
function rank(items, score, limit) {
  return items.map(item=>({item,score:score(item)})).filter(x=>x.score.some(Boolean))
    .sort((a,b)=>b.score[0]-a.score[0] || b.score[1]-a.score[1]).slice(0,limit).map(r=>r.item);
}
function knowledge(original,recent) {
  const current=normalize(original), prior=normalize(recent.join("\n"));
  return rank(entries,({aliases})=>{
    let direct=0,history=0;
    for(const {term,re} of aliases){
      if(re.test(current))direct=Math.max(direct,term.length);
      else if(re.test(prior))history=Math.max(history,term.length);
    }
    return [direct,history];
  },8);
}
export function sharedAcronym(original,translation) {
  for(const {aliases} of knowledge(original,[]))for(const {term,re} of aliases){
    if(/^[\x00-\x7f]+$/.test(term)&&/[A-Z]/.test(term)&&term.toUpperCase()===term &&
       re.test(normalize(original))&&re.test(normalize(translation)))return term;
  }
}
function features(s){
  const result=new Set();
  for(const tok of s.toLowerCase().match(/[a-z0-9]+|[\u3400-\u9fff]+/g)||[]){
    if(/^[a-z0-9]/.test(tok)){if(!stop.has(tok))result.add(tok);}
    else for(let i=1;i<tok.length;i++)result.add(tok.slice(i-1,i+1));
  }
  return result;
}
const examples=corpus.examples.map(example=>({example,terms:features(example.original+" "+example.translation)}));
const trimTurn=s=>{const chars=Array.from(s||"");return chars.length<=360?chars.join(""):chars.slice(0,180).join("")+"…"+chars.slice(-179).join("");};
export function context(history,current,overview){
  const turns=history.slice(-12).map(m=>({is_mine:m.is_mine,sender_role:m.sender_role,source_lang:m.source_lang,target_lang:m.target_lang,original:trimTurn(m.original),translation:trimTurn(m.translation)}));
  const recent=turns.slice(-4).map(t=>t.original+" "+t.translation);
  const query=features(current.original),prior=features(recent.join(" "));
  const related=rank(examples,({terms})=>{
    const weight=Math.sqrt(terms.size)||1;let current=0,previous=0;
    for(const term of terms){if(query.has(term))current++;if(prior.has(term))previous++;}
    return [current/weight,previous/weight];
  },3);
  const target=policy.languages[current.target_lang];
  return {trade_knowledge:knowledge(current.original,recent).map(x=>x.entry),reference_dialogues:related.map(x=>x.example),
    history:turns,meeting_documents:overview.slice(0,12).map(({doc_id,filename,summary,keywords})=>({doc_id,filename,summary:summary.slice(0,240),keywords:keywords.slice(0,8)})),
    current:{...current,source_language:policy.languages[current.source_lang],target_language:target},
    output_instruction:"译文、所有 note、subtext、risk、每个 suggested_question 及 uncertainty 全部使用 "+target+"。参考资料里的语言不是答复语言。只讨论当前条款。历史中的其他话题只有与当前发言明确关联时才使用。"};
}
