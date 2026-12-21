import {sha} from './failure-source.js';
const headings=['今天做了什么','经验','踩的坑','建议与想法'];
const shape=/^(r[12])\.(\d{8}-\d{6}-[a-z0-9]{1,8})\.([0-3])\.(?:([1-9]\d{0,5})\.)?[0-9a-f]{32}$/u;
export function parseReference(reference){
  const m=typeof reference==='string'&&reference.length<=100&&shape.exec(reference);
  if(!m||(m[1]==='r2')!==(m[4]!==undefined))return null;
  return {id:m[2],section:headings[Number(m[3])],headingLine:m[4]===undefined?undefined:Number(m[4])};
}
// Same physical-line stream for ranking and verification. Keep rc.1's conservative
// opener; only a bare, matching run at least as long as the opener can close it.
export function* unfencedLines(body){
  let fence;
  for(const entry of body.split(/\r?\n/).entries()){
    const line=entry[1];
    if(fence){
      const close=/^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line)?.[1];
      if(close&&close[0]===fence[0]&&close.length>=fence.length)fence=undefined;
      continue;
    }
    fence=/^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if(!fence)yield entry;
  }
}
export function sourcePointer(root,workspace,doc,{section:preferred,title:label,headingLine}={}){
  // Return the real section heading line, never a raw line of the document.
  let matched=false;const locations=new Map();
  for(const [offset,line] of unfencedLines(doc.body)){
    const h=/^##\s+(.+?)\s*$/u.exec(line);
    if(!h||!headings.includes(h[1]))continue;
    const n=doc.bodyLine+offset;
    if(!locations.has(h[1]))locations.set(h[1],n);
    if(h[1]===preferred&&n===headingLine){matched=true;break;}
  }
  // A line hint (from ranking or an r2 locator) must match a real heading of that name.
  if(headingLine!==undefined&&!matched)return null;
  const section=locations.has(preferred)?preferred:locations.keys().next().value;
  if(!section)return null;
  const index=headings.indexOf(section),first=locations.get(section),line=headingLine??first;
  // This is a version locator, not an authority-bearing token; callers recheck all permissions.
  const check=sha(JSON.stringify([root,workspace,doc.path,doc.id,doc.digest,index,line])).slice(0,32);
  const reference=line===first?`r1.${doc.id}.${index}.${check}`:`r2.${doc.id}.${index}.${line}.${check}`;
  return {sourceId:doc.id,title:label||`${doc.date} · 工作日记 · ${section}`,section,line,reference};
}
