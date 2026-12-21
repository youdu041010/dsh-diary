import {canonicalDir,loadVisibleSources,loadSource} from './failure-source.js';
import {rank,unsafeText,titleOnlyFallback} from './failure-rank.js';
import {matchingCards} from './failure-cards.js';
import {parseReference,sourcePointer} from './failure-reference.js';
const empty=status=>({status,verified:[],references:[]});

// Reference lookup repeats the same visibility and source checks as search. No stale
// ID, valid digest or historical access grants permission in a new workspace.
function inspectReference(root,ws,reference,beforeDay){
  const key=parseReference(reference);
  if(!key)return empty('invalid');
  function resolve(){
    const row=loadVisibleSources(root,ws,beforeDay).find(r=>r.id===key.id);
    const doc=row&&loadSource(root,ws,row);
    const pointer=doc&&sourcePointer(root,ws,doc,key);
    return pointer?.reference===reference?pointer:null;
  }
  const pointer=resolve()&&resolve();
  return pointer?{status:'ok',verified:[],references:[pointer]}:empty('unavailable');
}

// beforeDay is a test-only historical cutoff, never accepted from tool arguments.
export function searchFailures({root,workspace,query,reference,tool,limit,beforeDay}={}){
  const inspecting=reference!==undefined;
  if(inspecting){
    if(query!==undefined||tool!==undefined||limit!==undefined||!parseReference(reference))return empty('invalid');
  }else{
    limit=limit===undefined?3:limit;
    if(typeof query!=='string'||!query.trim()||query.length>384||/[\r\n\0]/.test(query)||unsafeText(query)||
      !Number.isInteger(limit)||limit<1||limit>5||
      (tool!==undefined&&(typeof tool!=='string'||!/^[-a-zA-Z0-9_]{1,80}$/.test(tool))))return empty('invalid');
  }
  if(beforeDay!==undefined&&!/^\d{4}-\d\d-\d\d$/.test(beforeDay))return empty('invalid');
  const r=canonicalDir(root),ws=canonicalDir(workspace);
  if(!r||!ws)return empty('unavailable');
  try{
    if(inspecting)return inspectReference(r,ws,reference,beforeDay);
    const rows=loadVisibleSources(r,ws,beforeDay),docs=[];let bytes=0;
    for(const row of rows){
      const d=loadSource(r,ws,row);if(!d)continue;
      bytes+=d.bytes;if(bytes>8*1024*1024)return empty('unavailable');docs.push(d);
    }
    const matches=matchingCards(docs,ws,query,tool,beforeDay);
    let ranked=rank(docs,query,tool);if(!ranked.length)ranked=titleOnlyFallback(docs,query,tool);
    const fresh=new Map(loadVisibleSources(r,ws,beforeDay).map(row=>[row.id,row]));
    const prior=new Map(docs.map(d=>[d.id,d])),used=new Set();
    function pointerFor(id,match){
      const row=fresh.get(id),p=prior.get(id);if(!row||!p||row.path!==p.path)return null;
      const doc=loadSource(r,ws,row);return doc?.digest===p.digest?sourcePointer(r,ws,doc,match):null;
    }
    const result=empty('ok');
    for(const card of matches){
      if(used.size>=limit)break;const pointer=pointerFor(card.sourceRef,ranked.find(x=>x.id===card.sourceRef));
      if(!used.has(card.sourceRef)&&pointer){result.verified.push({...card,reference:pointer.reference});used.add(card.sourceRef);}
    }
    for(const match of ranked){
      const {id}=match;if(used.size>=limit)break;if(used.has(id))continue;const ref=pointerFor(id,match);
      if(ref){result.references.push(ref);used.add(id);}
    }
    return result;
  }catch{return empty('unavailable');}
}
