import {tokenize} from './search.js';
import {unfencedLines} from './failure-reference.js';
const sections=new Set(['今天做了什么','经验','踩的坑','建议与想法']);
const topics=['PowerShell','Python','Windows','Start-Process','MSYS','DSH','UTF-8','Markdown','JSON','UIA','OCR','Git','SQLite','Node','Amber'];
const unsafe=/(?:-----BEGIN [^\n]*PRIVATE KEY|(?:password|passwd|api[_ -]?key|access[_ -]?token|client[_ -]?secret|authorization|cookie|密码|凭据|密钥)\s*[:=：]|\bBearer\s+\S+|\bsk-[\w-]{10,}|https?:\/\/\S+@)/i;
export const unsafeText=s=>unsafe.test(s);
function terms(s){
  // tokenize deliberately accepts dots in e.g. node.exe. A sentence-final dot
  // must not turn a standalone error identifier into a different term.
  return new Set([...tokenize(s)].map(t=>t.replace(/\.+$/u,'')).filter(t=>t.length>=2 && t.length<=80 && !['the','of','is','and','to','on','in','an'].includes(t)));
}
function topicOf(s){const lower=s.toLowerCase();return topics.filter(x=>lower.includes(x.toLowerCase())).slice(0,2).join(' / ');}
function chunks(doc){
  const out=[];let section=null,headingLine;
  for(const [offset,line] of unfencedLines(doc.body)){
    const h=/^##\s+(.+?)\s*$/.exec(line);if(h){section=sections.has(h[1])?h[1]:null;headingLine=doc.bodyLine+offset;continue;}
    if(!section || unsafe.test(line) || line.length>16384)continue;
    for(const text of line.split(/[；;。]|,\s*(?=[\u4e00-\u9fff])/u)){
      if(!text.trim() || text.includes('（本次没有记录）'))continue;
      const t=terms(text.slice(0,2048));if(t.size)out.push({id:doc.id,date:doc.date,section,headingLine,t,topic:topicOf(text)});
    }
  }return out;
}
// Only use an exact title term conjunction if the entire visible body search found nothing.
// Do not emit the free-text title or turn this fallback into a verified remedy.
export function titleOnlyFallback(docs,query,tool){
  const q=[...terms(query)];if(!q.length)return [];
  return docs.filter(d=>{if(!d.heading||unsafeText(d.heading))return false;const t=terms(d.heading);return (!tool||t.has(tool.toLowerCase()))&&q.every(k=>t.has(k));})
    .sort((a,b)=>b.id.localeCompare(a.id)).map(d=>({id:d.id,title:`${d.date} · 仅标题匹配，章节供定位`}));
}
// IDF and unique-term length normalization over the visible slice. Nothing derived from another workspace contributes to rank.
export function rank(docs,query,tool) {
  const q=[...terms(query)], corpus=[],df=new Map();let size=0;
  if(!q.length)return [];
  for(const d of docs)for(const c of chunks(d)){
    if(tool && !c.t.has(tool.toLowerCase()) && !(tool==='pwsh'&&/PowerShell|Start-Process/i.test(c.topic)))continue;
    corpus.push(c);if(corpus.length>30000)throw Error('candidate corpus limit');size+=c.t.size;
    for(const t of q)if(c.t.has(t))df.set(t,(df.get(t)??0)+1);
  }
  if(!corpus.length)return [];const avg=size/corpus.length;const best=new Map();
  for(const c of corpus){
    let score=0;for(const t of q)if(c.t.has(t))score+=Math.log(1+(corpus.length-df.get(t)+0.5)/(df.get(t)+0.5))*2.2/(1+1.2*(0.25+0.75*c.t.size/avg));
    if(score && score>(best.get(c.id)?.score??0))best.set(c.id,{score,id:c.id,section:c.section,headingLine:c.headingLine,title:`${c.date} · ${c.topic||'工作日记'} · ${c.section}`});
  }
  return [...best.values()].sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id));
}
