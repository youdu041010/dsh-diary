import fs from 'node:fs';
import {sha} from './failure-source.js';
import {localDateOf} from './store.js';
import {unsafeText} from './failure-rank.js';
// Public releases ship without workspace-bound cards.
const reviewed = {};
export function validateCard(b,pin){
  if(b.length>8192||sha(b)!==pin)return null;
  const raw=b.toString('utf8').replace(/\r\n/g,'\n');
  const match=/^---\nmeta: ([^\n]+)\n---\n## 确认\n([^\n]+)\n## 适用\n([^\n]+)\n## 不适用\n([^\n]+)\n## 历史解法\n([^\n]+)\n## 证据\n([^\n]+)\n?$/u.exec(raw);
  if(!match || unsafeText(raw))return null;
  const m=JSON.parse(match[1]);
  if(m.schemaVersion!==1||m.status!=='verified'||!/^fm-[a-z-]{1,48}$/.test(m.cardId)||!/^\d{4}-\d\d-\d\d$/.test(m.verifiedAt)||![m.sourceHash,m.workspaceKey].every(h=>/^[a-f0-9]{64}$/.test(h)))return null;
  if(!m.requiredTerms?.length||!m.requiredTerms.every(g=>Array.isArray(g)&&g.length&&g.every(s=>typeof s==='string'&&s.length>0))||!Array.isArray(m.excludeTerms))return null;
  return {...m,checkFirst:match[2],appliesWhen:match[3],notWhen:match[4],fix:match[5]};
}
export function matchingCards(docs,workspace,query,tool,beforeDay){
  const key=sha(workspace),q=query.toLowerCase(),out=[],today=localDateOf();
  for(const [name,pin] of Object.entries(reviewed)){
    try{
      const m=validateCard(fs.readFileSync(new URL('./cards/'+name,import.meta.url)),pin);
      if(!m||m.platform!==process.platform||m.workspaceKey!==key||(tool&&m.tool!==tool)||m.verifiedAt>today||(beforeDay&&m.verifiedAt>=beforeDay))continue;
      const listedExclusions=m.notWhen.split(/[，、。]/u).map(s=>s.trim().replace(/^或/u,'').toLowerCase()).filter(s=>s.length>=4);
      if(!m.requiredTerms.every(g=>g.some(t=>q.includes(t)))||[...m.excludeTerms,...listedExclusions].some(t=>q.includes(t)))continue;
      if(!docs.some(d=>d.id===m.sourceRef&&d.digest===m.sourceHash))continue;
      const {cardId,title,checkFirst,appliesWhen,notWhen,fix,sourceRef,verifiedAt}=m;
      out.push({cardId,title,checkFirst,appliesWhen,notWhen,fix,sourceRef,verifiedAt});
    }catch{/* optional cards must not prevent source retrieval */}
  }
  return out;
}
