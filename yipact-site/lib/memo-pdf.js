// Use the standard PDF Latin and CJK font collections so exported Chinese,
// Japanese and Korean text remains searchable and printable.
const fontFamilies=[
  ["SC","STSong-Light","GB1","UniGB-UTF16-H",5],
  ["JP","HeiseiKakuGo-W5","Japan1","UniJIS-UTF16-H",5],
  ["KR","HYGoThic-Medium","Korea1","UniKS-UTF16-H",2],
];
const utf16hex=text=>{
  let hex="";
  for(let i=0;i<text.length;i++)hex+=text.charCodeAt(i).toString(16).padStart(4,"0");
  return hex;
};
const decimal=value=>Number(value.toFixed(2));
function glyphFont(c,span,b){
  if(c.codePointAt(0)>126){
    if(/[\uac00-\ud7a3\u1100-\u11ff]/u.test(c))return "KR";
    if(/[\u3040-\u30ff]/u.test(c))return "JP";
    return "SC";
  }
  if(span.code)return "Mono";
  if(span.italic)return (span.bold||b.heading)?"BoldItalic":"Italic";
  return (span.bold||b.heading)?"Bold":"Latin";
}
function letterWidth(c,font){
  if(font==="Mono")return 0.6;
  if(fontFamilies.some(f=>f[0]===font))return 1;
  if(c===" ")return .278;
  if(".,:;!'ijlI|".includes(c))return .28;
  if("(){}[]ft-".includes(c))return .355;
  if("MWmw@%".includes(c))return .88;
  if(/[A-Z]/.test(c))return .70;
  return .56;
}
export function makePdf(blocks){
  const objects=[null,null,null],pages=[];
  const add=value=>{objects.push(value);return objects.length-1;};
  const fonts={};
  for(const [key,name] of Object.entries({Latin:"Helvetica",Bold:"Helvetica-Bold",Italic:"Helvetica-Oblique",BoldItalic:"Helvetica-BoldOblique",Mono:"Courier"}))
    fonts[key]=add("<< /Type /Font /Subtype /Type1 /BaseFont /"+name+" /Encoding /WinAnsiEncoding >>");
  for(const [key,face,collection,cmap,supplement] of fontFamilies){
    const child=add("<< /Type /Font /Subtype /CIDFontType0 /BaseFont /"+face+" /CIDSystemInfo << /Registry (Adobe) /Ordering ("+collection+") /Supplement "+supplement+" >> /DW 1000 >>");
    fonts[key]=add("<< /Type /Font /Subtype /Type0 /BaseFont /"+face+" /Encoding /"+cmap+" /DescendantFonts ["+child+" 0 R] >>");
  }
  const resources="<< /Font << "+Object.entries(fonts).map(([key,id])=>"/"+key+" "+id+" 0 R").join(" ")+" >> >>";
  let stream=[],y=790;
  function page(){
    const commands=stream.join("\n")+"\n";
    const content=add("<< /Length "+commands.length+" >>\nstream\n"+commands+"endstream");
    pages.push(add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources "+resources+" /Contents "+content+" 0 R >>"));
    stream=[];y=790;
  }
  for(const b of blocks){
    const size=b.heading?[22,16,13,12,11,11][b.heading-1]:(b.code?10:11);
    const left=48+Math.min(8,b.level)*12+(b.quoted?8:0);
    let x=left,line=[];
    const lineHeight=size*1.52;
    function flush(){
      if(y<42+size)page();
      if(b.quoted)stream.push("q .33 .51 .51 RG 1.3 w "+(left-6)+" "+decimal(y-4)+" m "+(left-6)+" "+decimal(y+lineHeight-4)+" l S Q");
      for(const g of line){
        const gx=decimal(g.x),gw=decimal(g.width);
        if(g.highlight)stream.push("q 1 .94 .47 rg "+gx+" "+decimal(y-2)+" "+gw+" "+decimal(size+4)+" re f Q");
        const cjk=["SC","JP","KR"].includes(g.font);
        const text=cjk?utf16hex(g.text):Array.from(g.text,c=>c.charCodeAt(0).toString(16).padStart(2,"0")).join("");
        const thick=cjk&&(b.heading||g.bold);
        stream.push("q .13 .20 .22 rg BT /"+g.font+" "+size+" Tf "+(thick?"2 Tr 0.32 w ":"")+"1 0 "+(g.italic&&cjk?".19":"0")+" 1 "+gx+" "+decimal(y)+" Tm <"+text+"> Tj ET Q");
        if(g.strike)stream.push("q .13 .20 .22 RG .6 w "+gx+" "+decimal(y+size*.32)+" m "+decimal(g.x+g.width)+" "+decimal(y+size*.32)+" l S Q");
      }
      x=left;line=[];y-=lineHeight;
    }
    if(b.heading)y-=6;
    const all=b.marker?[{text:b.marker},...b.runs]:b.runs;
    for(const span of all){
      for(const char of span.text.replace(/\t/g,"    ")){
        if(char==="\n"){flush();continue;}
        const font=glyphFont(char,span,b),width=letterWidth(char,font)*size;
        if(x+width>548&&line.length)flush();
        const last=line.at(-1);
        if(last&&last.span===span&&last.font===font){last.text+=char;last.width+=width;}
        else line.push({...span,span,font,x,width,text:char});
        x+=width;
      }
    }
    flush();y-=6;
  }
  if(stream.length||!pages.length)page();
  objects[1]="<< /Type /Catalog /Pages 2 0 R >>";
  objects[2]="<< /Type /Pages /Count "+pages.length+" /Kids ["+pages.map(id=>id+" 0 R").join(" ")+"] >>";
  const chunks=["%PDF-1.7\n"],offsets=[0];let length=chunks[0].length;
  for(let i=1;i<objects.length;i++){
    const obj=i+" 0 obj\n"+objects[i]+"\nendobj\n";
    offsets.push(length);chunks.push(obj);length+=obj.length;
  }
  const index=offsets.slice(1).map(pos=>String(pos).padStart(10,"0")+" 00000 n \n").join("");
  chunks.push("xref\n0 "+objects.length+"\n0000000000 65535 f \n"+index+"trailer\n<< /Size "+objects.length+" /Root 1 0 R >>\nstartxref\n"+length+"\n%%EOF\n");
  return new TextEncoder().encode(chunks.join(""));
}

