// Explicit, bounded evaluation. Uses fictional summaries only, never RDS.
const fs=require('node:fs');
const path=require('node:path');
const ai=require('../ai-triage');
async function main(){
 if(process.env.SRCA_AI_EVAL_APPROVED!=='true')throw Error('Explicit approval is required for a paid provider evaluation.');
 const secretFile=process.env.SRCA_AI_EVAL_SECRET_FILE;
 if(!secretFile)throw Error('Provide a private key-file path outside the repository.');
 const key=fs.readFileSync(secretFile,'utf8').trim();
 const fixtures=require('./triage-inquiries.json');
 if(fixtures.length!==30)throw Error('Evaluation requires exactly 30 labeled fictional cases.');
 const out=path.resolve(process.env.SRCA_AI_EVAL_OUTPUT || 'evaluation/results.json');
 const existing=fs.existsSync(out);
 if(existing && process.env.SRCA_AI_EVAL_RESUME!=='true')throw Error('Results already exist; explicit resume is required.');
 const owners=[{staff_id:'1',role:'admin',assigned:2},{staff_id:'2',role:'editor',assigned:0}];
 const report=existing ? JSON.parse(fs.readFileSync(out,'utf8')) : {model:ai.MODEL,startedUTC:new Date().toISOString(),dataset:'30 fictional, pre-labeled inquiries; not independently labeled by client',
   spendLimitUSD:1,maxRequests:30,reservedPerRequestUSD:0.01,maxReservedUSD:0.30,results:[],liveRequests:0};
 if(report.completed || report.model!==ai.MODEL)throw Error('Cannot resume a completed evaluation or change its model.');
 report.failedAttempts=report.failedAttempts||[];
 report.maxRequests=40;report.maxReservedUSD=0.40;
 const persist=()=>fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
 persist();
 for(const item of fixtures){
  if(report.liveRequests>=40)break;
  const old=report.results.find(r=>r.id===item.id);if(old&&!old.error)continue;
  if(old){report.failedAttempts.push(old);report.results=report.results.filter(r=>r.id!==item.id);}
  const entry={id:item.id,expected:{type:item.type,pillars:item.pillars,spam:item.spam}};
  report.liveRequests++;persist(); // Durable reservation; no automatic retry.
  try{
   entry.predicted=await ai.classify(item.summary,owners,{env:{SRCA_AI_ENABLED:'true',SRCA_AI_BUDGET_USD:'1',GEMINI_API_KEY:key},onUsage:u=>{entry.usage=u;},onFailure:status=>{entry.providerStatus=status;}});
   entry.correct={type:entry.predicted.type===item.type,pillars:[...entry.predicted.pillars].sort().join() === [...item.pillars].sort().join(),spam:entry.predicted.spam===item.spam};
  }catch(e){entry.error='Provider unavailable or invalid structured response';}
  report.results.push(entry);persist();
  // Stop on failure rather than repeatedly spending against an invalid key/quota.
  if(entry.error)break;
  console.log('Evaluated fictional inquiry '+item.id);
 }
 const metrics={};for(const field of ['type','pillars','spam'])metrics[field]={correct:report.results.filter(r=>r.correct?.[field]).length,total:30};
 report.metrics=metrics;report.completed=report.results.length===30&&report.results.every(r=>!r.error);
 report.inputTokens=[...report.results,...report.failedAttempts].reduce((n,r)=>n+(r.usage?.promptTokenCount||0),0);
 report.outputTokens=[...report.results,...report.failedAttempts].reduce((n,r)=>n+(r.usage?.candidatesTokenCount||0)+(r.usage?.thoughtsTokenCount||0),0);
 report.estimatedPaidCostUSD=report.inputTokens*0.30/1e6+report.outputTokens*2.50/1e6;
 report.costNote='Standard Gemini 3.5 Flash-Lite text rates checked 2026-12-02, excluding other account activity/taxes; free tier may bill zero.';
 report.finishedUTC=new Date().toISOString();persist();
 console.log(JSON.stringify({completed:report.completed,liveRequests:report.liveRequests,metrics:report.metrics,estimatedPaidCostUSD:report.estimatedPaidCostUSD}));
 if(!report.completed)process.exitCode=1;
}
main().catch(()=>{console.error('Evaluation stopped safely. Check configuration; no secret or provider error body is logged.');process.exitCode=1;});
