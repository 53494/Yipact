import { check, first, rows } from "./common.js";
import { previewFor } from "./document-assets.js";

export function csvRows(source, keepLineBreaks = false) {
  const records = [];
  let row = [], cell = "", quoted = false, started = false;
  const value = () => cell.replace(/\r\n|\r|\n/g, keepLineBreaks ? "\n" : " ");
  const finishRow = () => {
    if (started || row.length || cell) row.push(value());
    records.push(row);
    row = []; cell = ""; started = false;
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"' && quoted && source[i+1] === '"') { cell += '"'; i++; }
    else if (c === '"' && (quoted || !cell.length)) { quoted = !quoted; started = true; }
    else if (c === "," && !quoted) { row.push(value()); cell = ""; started = true; }
    else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && source[i+1] === "\n") i++;
      finishRow();
    } else { cell += c; started = true; }
  }
  if (started || row.length) finishRow();
  return records;
}

function length(text) { return /[\uD800-\uDBFF]/.test(text) ? [...text].length : text.length; }
function linesFor(text,hasCsvRows=false) {
  if (!text && !hasCsvRows) return [];
  let offset = 0;
  return text.split("\n").map((line,i) => {
    const item = {line_no:i+1, text:line, start_offset:offset, end_offset:offset + length(line)};
    offset = item.end_offset + 1;
    return item;
  });
}
function lineNo(lines,offset) {
  let lo=0, hi=lines.length;
  while (lo<hi) {
    const mid=Math.floor((lo+hi)/2);
    if (lines[mid].start_offset<=offset) lo=mid+1; else hi=mid;
  }
  return lo;
}

export function chunkRanges(text) {
  const lines = linesFor(text);
  const window = /[\s\S]{1,900}/uy;
  let units=0, offset=0; const parts=[];
  while (units < text.length) {
    window.lastIndex=units;
    let part=window.exec(text)[0];
    if (units + part.length < text.length) {
      const last=part.lastIndexOf("\n");
      if (last>=0 && length(part.slice(0,last))>=450) part=part.slice(0,last+1);
    }
    const trimmed=part.trim(), size=length(part);
    if (trimmed) {
      const start=offset + length(part.slice(0,part.length-part.trimStart().length));
      const end=start+length(trimmed);
      parts.push({text:trimmed,chunk_id:"c"+(parts.length+1),
        start_offset:start,end_offset:end,start_line:lineNo(lines,start),end_line:lineNo(lines,end-1)});
    }
    units += part.length;
    if (units === text.length) break;
    units -= [...part].slice(-120).join("").length;
    offset += size-120;
  }
  return parts;
}

// Legacy uploads only retained overlapping retrieval slices.
function legacyView(slices) {
  let text="", size=0;
  const spans=[];
  for (const slice of slices) {
    let overlap=Math.min(120,text.length,slice.length);
    while (overlap && !text.endsWith(slice.slice(0,overlap))) overlap--;
    if (text && !overlap) { text+="\n"; size++; }
    const start=size-length(slice.slice(0,overlap));
    text+=slice.slice(overlap);
    size=start+length(slice);
    spans.push([start,size]);
  }
  const lines=linesFor(text);
  return {text,lines,chunks:spans.map(([start,end],i)=>({chunk_id:"c"+(i+1),
    start_offset:start,end_offset:end,start_line:lineNo(lines,start),end_line:lineNo(lines,end-1)}))};
}

export async function documentView(db,code,id, withPreview = true) {
  const doc=await first(db,"SELECT info FROM docs WHERE id=? AND code=?",id,code);
  check(doc,404,"找不到会议资料。");
  const {doc_id,filename,size_bytes,summary,keywords}=JSON.parse(doc.info);
  const file_type=filename.split(".").pop().toLowerCase();
  const pages=await rows(db,"SELECT page,content FROM pages WHERE doc=? ORDER BY page",id);
  const sourcePages=pages.filter(p=>p.page<0).reverse();
  const stored=pages.filter(p=>p.page>=0).flatMap(p=>JSON.parse(p.content));
  let full_text,lines,chunks,csv_rows=null,csv_display_rows=null;
  if (sourcePages.length) {
    const source=sourcePages.map(p=>p.content).join("");
    if (file_type === "csv") {
      csv_display_rows = csvRows(source, true);
      csv_rows = csv_display_rows.map(row => row.map(cell => cell.replaceAll("\n", " ")));
    }
    full_text=csv_rows?csv_rows.map(row=>row.join(" | ")).join("\n"):source;
    lines=linesFor(full_text,!!csv_rows?.length);
    chunks=stored.map(({text,...range})=>range);
  } else {
    ({text:full_text,lines,chunks}=legacyView(stored));
    if (file_type==="csv") csv_rows=lines.map(l=>l.text.split(" | "));
  }
  const preview = withPreview ? await previewFor(db,code,id) : null;
  return {doc_id,filename,size_bytes,summary,keywords,file_type,full_text,lines,
    line_count:lines.length,chunks,csv_headers:csv_rows?.[0]??null,...(csv_rows?{csv_rows}:{}),
    ...(csv_display_rows && withPreview ? {csv_display_rows}:{}), ...(preview ? {preview} : {})};
}

function pointSlice(text,left,right) {
  return /[\uD800-\uDBFF]/.test(text)?[...text].slice(left,right).join(""):text.slice(left,right);
}
function *tokens(source) {
  for (const match of source.matchAll(/[\u3400-\u9fff]+|(?:(?![\u3400-\u9fff])[\p{L}\p{N}])+/gu)) {
    const [word]=match, index=match.index;
    if (/^[\u3400-\u9fff]/.test(word) && word.length>1) {
      for(let n=0;n<word.length-1;n++) yield [word.slice(n,n+2),index+n,index+n+2];
    } else {
      let end=index+word.length;
      if (/^\d+$/.test(word) && /[%％]/.test(source[end]||"")) end++;
      yield [word.toLowerCase(),index,end];
    }
  }
}
const stop=new Set("a an and at by for in is of on or the to with".split(" "));
function clauseSpan(text,excerpt) {
  const wanted=new Set([...tokens(excerpt)].map(t=>t[0]).filter(t=>!stop.has(t)));
  let best=null, bestScore=0, bestWidth=Infinity, offset=0;
  const hits=new Map();
  for (const [i,line] of text.split("\n").entries()) {
    for(const [term,left,right] of tokens(line)) {
      if (!wanted.has(term)) continue;
      hits.delete(term);hits.set(term,[i,offset+left]);
      let coverage=0;
      for(const [word,[row,first]] of [...hits].reverse()) {
        if(i-row>2) break;
        coverage+=length(word);
        const width=offset+right-first, score=coverage**2/(width+coverage);
        if(score>bestScore || (score===bestScore && width<bestWidth)) {
          bestScore=score;bestWidth=width;best=[first,offset+right];
        }
      }
    }
    offset+=line.length+1;
  }
  return best;
}

export async function enrichRef(db,code,ref) {
  const view=await documentView(db,code,ref.doc_id,false);
  if (!view.chunks.length) return ref;
  const chunk=view.chunks.find(c=>c.chunk_id===ref.chunk_id);
  const start=chunk?.start_offset??0;
  let text;
  if(chunk) {
    text=view.lines.slice(chunk.start_line-1,chunk.end_line).map(line=>
      pointSlice(line.text,Math.max(0,start-line.start_offset),chunk.end_offset-line.start_offset)
    ).join("\n");
  } else text=view.full_text;
  const excerpt=String(ref.excerpt||"");
  const index=excerpt.trim()?text.indexOf(excerpt):-1;
  let span=index>=0?[index,index+excerpt.length]:null;
  if(!span && excerpt.trim()) {
    const pattern=excerpt.trim().split(/\s+/u).map(s=>s.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,"\\$&")).join("\\s+");
    const match=new RegExp(pattern,"u").exec(text);
    span=match?[match.index,match.index+match[0].length]:clauseSpan(text,excerpt);
  }
  if(!span) {
    const chosen=chunk||view.chunks[0];
    const line=view.lines[chosen.start_line-1];
    const matched=pointSlice(line.text,chosen.start_offset-line.start_offset,chosen.end_offset-line.start_offset).trimEnd();
    return {...ref,...chosen,chunk_id:ref.chunk_id,matched_text:matched};
  }
  const [left,right]=span, start_offset=start+length(text.slice(0,left));
  const matched=text.slice(left,right), end_offset=start_offset+length(matched);
  return {...ref,start_offset,end_offset,start_line:lineNo(view.lines,start_offset),
    end_line:lineNo(view.lines,end_offset-1),matched_text:pointSlice(matched,0,1000)};
}
