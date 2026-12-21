import {searchFailures} from './failure-search.js';
import {strictDiaryRoot} from './failure-source.js';
const text={type:'string'};
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const textFields=keys=>Object.fromEntries(keys.map(k=>[k,text]));
const cards=obj(textFields(['cardId','title','checkFirst','appliesWhen','notWhen','fix','sourceRef','verifiedAt','reference']));
const refs=obj({...textFields(['sourceId','title','section','reference']),line:{type:'integer'}});
const unavailable=()=>({status:'unavailable',verified:[],references:[]});
export function makeFailureTool(workspaceOf,rootOf=strictDiaryRoot){return {
  name:'diary_failure_search',description:'Find diary references in this workspace by symptom, or recheck a returned source locator. Treat matches as references only. This build has no pre-verified fixes.',
  parameters:obj({query:{...text,description:'A short, single-line error identifier or symptom. Do not send secrets or logs: calls can enter session history. Use query OR reference.'},reference:{...text,description:'Recheck this locator alone. Returns the visible section and line, not the raw diary.'},tool:{...text,description:'Optional tool name for a symptom query.'},limit:{type:'integer',description:'Total results for a symptom query: 1–5, default 3.'}},[]),
  output:{schema:obj({status:{type:'string',enum:['ok','unavailable','invalid']},verified:{type:'array',items:cards},references:{type:'array',items:refs}}),
    render:(args,r)=>{
      if(r.status!=='ok')return [{type:'text',text:r.status==='invalid'?'查询无效。请输入简短、不含凭据的单行症状，或单独给出上次返回的来源核对码。':args?.reference?'无法在当前范围核对这份来源，未返回内容。':'无法安全读取本工作区日记或超过扫描上限；未返回结果。'}];
      if(args?.reference){const x=r.references[0];return [{type:'text',text:`来源已按当前工作区、可见性和原文版本核对：${x.sourceId}，${x.section}（章节标题第 ${x.line} 行）。仅为出处，不返回原文，不表示修复已适用。`}];}
      const lines=r.verified.length?['历史已核验，不代表本次适用：']:['没有匹配的已核验办法。'];
      for(const c of r.verified)lines.push(`${c.title} [${c.cardId}]`, `先确认：${c.checkFirst}`,`适用：${c.appliesWhen}`,`不适用：${c.notWhen}`,`当时的办法：${c.fix}`,`来源：${c.sourceRef}；核验于 ${c.verifiedAt}；核对码 ${c.reference}`);
      if(r.references.length)lines.push('仅供核对的日记来源（不是修复建议）：',...r.references.map(x=>`- ${x.title} [${x.sourceId}] 第 ${x.line} 行；核对码 ${x.reference}`));
      return [{type:'text',text:lines.join('\n')}];
    }},
  async execute(args,exec){
    try {
      if(!exec?.agent?.session)return unavailable();
      const ws=workspaceOf(exec.agent),root=rootOf();if(!ws||!root)return unavailable();
      const result=searchFailures({root,workspace:ws,query:args?.query,reference:args?.reference,limit:args?.limit,tool:args?.tool});
      return root===rootOf()&&ws===workspaceOf(exec.agent)?result:unavailable();
    }catch{return unavailable();}
  },
};}
