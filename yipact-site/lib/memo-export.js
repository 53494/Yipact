import MarkdownIt from "markdown-it";
import { strToU8,zipSync } from "fflate";
import { makePdf } from "./memo-pdf.js";
const md=new MarkdownIt("commonmark",{html:false}).enable("strikethrough");
md.inline.ruler.before("emphasis","memo_mark",(state,silent)=>{
  if(!state.src.startsWith("==",state.pos))return false;
  if(!silent)state.push("mark_delimiter","",0).content="==";
  state.pos+=2;
  return true;
});
function spans(tokens){
  const paired=new Set(),styles=new Set(),out=[];
  let pending=null,highlight=false,link=null;
  for(const [i,t] of tokens.entries()){
    if(["softbreak","hardbreak"].includes(t.type))pending=null;
    if(t.type!=="mark_delimiter")continue;
    if(pending===null)pending=i;
    else{paired.add(pending);paired.add(i);pending=null;}
  }
  const add=(text,code=false)=>out.push({text,code,bold:styles.has("strong"),italic:styles.has("em"),strike:styles.has("s"),highlight});
  for(const [i,t] of tokens.entries()){
    if(paired.has(i)){highlight=!highlight;continue;}
    if(t.type==="link_open"){link={href:t.attrGet("href"),start:out.length};continue;}
    if(t.type==="link_close"){
      if(link?.href && link.href.replace(/^mailto:/,"")!==out.slice(link.start).map(s=>s.text).join(""))
        add(" ("+link.href+")");
      link=null;continue;
    }
    if(t.nesting===1)styles.add(t.tag);
    else if(t.nesting===-1)styles.delete(t.tag);
    else if(["softbreak","hardbreak"].includes(t.type))add("\n");
    else if(t.content)add(t.content,t.type==="code_inline");
  }
  return out;
}
function parse(content) {
  const blocks=[],lists=[];let heading=0,quotes=0,marker="";
  for(const t of md.parse(content,{})){
    if(t.type==="heading_open")heading=Number(t.tag.slice(1));
    else if(t.type==="heading_close")heading=0;
    else if(t.tag==="blockquote")quotes+=t.nesting;
    else if(t.type==="ordered_list_open")lists.push(Number(t.attrGet("start")??1));
    else if(t.type==="bullet_list_open")lists.push(null);
    else if(t.type==="ordered_list_close"||t.type==="bullet_list_close")lists.pop();
    else if(t.type==="list_item_open"){
      const i=lists.length-1;
      marker=lists[i]===null?"• ":String(lists[i]++)+". ";
    }else if(["inline","fence","code_block","hr"].includes(t.type)){
      const code=t.type==="fence"||t.type==="code_block";
      const runs=code?[{text:t.content.replace(/\n$/,""),code:true}]:t.type==="hr"?[{text:"────"}]:spans(t.children||[]);
      blocks.push({heading,quoted:!!quotes,level:lists.length,marker,runs,code});
      marker="";
    }
  }
  return blocks;
}
const escape=s=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
function docx(blocks) {
  const ns="http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraphs=blocks.map(b=>{
    const indent=b.level||b.quoted||b.code?Math.min(8,Math.max(1,b.level))*340:0;
    const props='<w:pPr><w:spacing w:after="120"/><w:ind w:left="'+indent+'" w:hanging="'+(b.marker?230:0)+'"/>'+
      (b.heading?'<w:outlineLvl w:val="'+(b.heading-1)+'"/>':"")+'</w:pPr>';
    const runs=(b.marker?[{text:b.marker},...b.runs]:b.runs).map(s=>{
      const size=b.heading?[44,32,26,24,22,22][b.heading-1]:(s.code?20:22);
      const font=s.code?"Consolas":"Microsoft YaHei";
      const props='<w:rPr><w:rFonts w:eastAsia="Microsoft YaHei" w:ascii="'+font+'" w:hAnsi="'+font+'"/><w:sz w:val="'+size+'"/>'+
        ((b.heading||s.bold)?'<w:b/>':"")+(s.italic?'<w:i/>':"")+(s.strike?'<w:strike/>':"")+(s.highlight?'<w:highlight w:val="yellow"/>':"")+"</w:rPr>";
      const parts=s.text.split(/(\n|\t)/).map(item=>item==="\n"?"<w:br/>":item==="\t"?"<w:tab/>":'<w:t xml:space="preserve">'+escape(item)+'</w:t>').join("");
      return "<w:r>"+props+parts+"</w:r>";
    });
    return "<w:p>"+props+runs.join("")+"</w:p>";
  }).join("");
  return zipSync({
    "[Content_Types].xml":strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels":strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml":strToU8('<w:document xmlns:w="'+ns+'"><w:body>'+paragraphs+'<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="880" w:bottom="880" w:left="960" w:right="960"/></w:sectPr></w:body></w:document>')
  });
}
export function exportMemo(content,format,filename) {
  const blocks=parse(content.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/gu,"�"));
  const files={
    txt:["text/plain; charset=utf-8",()=>blocks.map(b=>"  ".repeat(Math.max(0,b.level-1))+b.marker+b.runs.map(s=>s.text).join("")).join("\n\n")],
    docx:["application/vnd.openxmlformats-officedocument.wordprocessingml.document",()=>docx(blocks)],
    pdf:["application/pdf",()=>makePdf(blocks)]
  };
  const [mime,render]=files[format];
  const base=(filename||"memo").split(/[\\/]/).pop().replace(/^[. ]+|[. ]+$/g,"")||"memo";
  const escaped=encodeURIComponent((base+"."+format).toWellFormed()).replace(/['()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
  return new Response(render(),{headers:{"Content-Type":mime,"Cache-Control":"no-store","Content-Disposition":'attachment; filename="memo.'+format+'"; filename*=UTF-8'+ "''"+escaped}});
}

