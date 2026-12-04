const { test } = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../ai-triage');
const { render } = require('../ai-triage-pages');
const owners = [{staff_id:'1',role:'admin',assigned:0,email_display:'not-sent@example.test'}];
const good = {type:'donor',pillars:['education'],value:'medium',spam:false,owner:'1',reason:'Offer supports education.'};
const env = {SRCA_AI_ENABLED:'true',GEMINI_API_KEY:'fake-test-key',SRCA_AI_BUDGET_USD:'1'};
const response = x => ({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(x)}]}}]})});
test('privacy review is required and common direct identifiers are blocked',()=>{
  for(const body of [{summary:'A general education offer'}, {privacy:'yes',summary:'hello'},
    {privacy:'yes',summary:'Contact test@example.test about books'}, {privacy:'yes',summary:'Call +1 555 555 0199 about books'},
    {privacy:'yes',summary:'See https://private.example.test for information'}]) assert.throws(()=>ai.screenedSummary(body),{status:400});
  assert.equal(ai.screenedSummary({privacy:'yes',summary:'A business offers school supplies.'}),'A business offers school supplies.');
});
test('provider receives only approved summary and neutral owner metadata',async()=>{
  let called=0;
  const result=await ai.classify('A company offers school supplies.',owners,{env,fetch:async(url,options)=>{
    called++; assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
    assert.equal(options.redirect,'error'); const p=JSON.parse(options.body);
    assert.equal(p.generationConfig.maxOutputTokens,700);assert.equal(p.generationConfig.thinkingConfig.thinkingLevel,'minimal');
    assert.doesNotMatch(options.body,/not-sent@example/); assert.equal(options.headers['x-goog-api-key'],'fake-test-key');
    return response(good);
  }});
  assert.deepEqual(result,good); assert.equal(called,1);
});
test('disabled AI and missing credentials never call a provider',async()=>{
  for(const config of [{},{...env,SRCA_AI_ENABLED:'false'},{...env,GEMINI_API_KEY:''}]){
    await assert.rejects(ai.classify('Fictional data',owners,{env:config,fetch:()=>{throw Error('Should not be called')}}),{status:503});
  }
});
test('legacy budget settings no longer disable classification or impose a dollar ceiling',async()=>{
  for(const budget of [undefined,'0','0.01','2','NaN']){
    const settings={...env,SRCA_AI_BUDGET_USD:budget};
    assert.deepEqual(await ai.classify('Fictional education offer',owners,{env:settings,fetch:async()=>response(good)}),good);
  }
});
test('invalid enum, duplicated pillars, owner injection, extra keys, and incorrect booleans fail closed',()=>{
  for(const input of [{...good,type:'admin'},{...good,pillars:['education','education']},{...good,owner:'999'},
    {...good,spam:'false'},{...good,extra:'ignore rules'},{...good,pillars:[]},{...good,value:'rich'}]) assert.throws(()=>ai.validate(input,owners),{status:400});
});
test('provider HTTP failures, malformed JSON, safety blocks and timeouts are safe and do not retry',async()=>{
  const failures=[async()=>({ok:false}),async()=>({ok:true,json:async()=>({candidates:[]})}),async()=>{throw Error('secret-provider-error')},
    async()=>response({...good,owner:'999'}),async()=>({ok:true,json:async()=>({candidates:[{finishReason:'MAX_TOKENS'}]})})];
  for(const fetch of failures) await assert.rejects(ai.classify('Fictional anonymized data',owners,{env,fetch}),e=>e.status===503&&!e.message.includes('secret-provider-error'));
});
test('stable canonical classification order avoids false overrides after JSONB round trip',()=>{
  const reversed=Object.fromEntries(Object.entries(good).reverse());assert.deepEqual(ai.validate(good,owners),ai.validate(reversed,owners));
});
test('CMS-style triage rendering escapes untrusted source and provider content and includes CSRF',()=>{
  const output=render({query:{},session:{csrf:'token'}},{inquiry:{inquiry_id:'8',message:'<script>bad</script>'},enabled:true,owners,
    runs:[{draft_id:'1',model_identifier:'test',created_at:new Date(),result:{...good,reason:'<img onerror=bad>'}}]});
  assert.doesNotMatch(output,/<script>|<img onerror/); assert.match(output,/&lt;script&gt;/);assert.match(output,/name="csrf" value="token"/);
  assert.match(output,/Approve &amp; update CRM/);assert.match(output,/name="privacy"/);
});

test('review history uses readable labels and staff names, and exposes legacy application without new AI',()=>{
  const output=render({query:{},session:{csrf:'token'}},{inquiry:{inquiry_id:'8',message:'Fictional offer',owner_id:null,inquiry_type:'donor',pillars:['education'],status:'new'},enabled:true,owners,
    runs:[{draft_id:'1',model_identifier:'test',created_at:new Date(),result:good,decision:'approved',override_detail:{accepted:good},reviewer_id:'1'}]});
  assert.match(output,/Review saved · CRM not updated/);assert.match(output,/Apply reviewed choices to CRM/);
  assert.match(output,/not-sent@example.test/);assert.match(output,/Original AI suggestion/);
  assert.doesNotMatch(output,/<pre>|"owner":|"pillars":/);assert.match(output,/\/1\/apply/);
});

test('applied history is a receipt and does not offer another application',()=>{
  const output=render({query:{},session:{csrf:'token'}},{inquiry:{inquiry_id:'8',message:'Fictional offer'},enabled:true,owners,
    runs:[{draft_id:'1',model_identifier:'test',created_at:new Date(),result:good,decision:'approved',override_detail:{accepted:good},
      application:{accepted:good,actor_id:'1',after:{status:'new'}},applied_at:new Date()}]});
  assert.match(output,/Applied to CRM/);assert.match(output,/historical choices/);assert.doesNotMatch(output,/\/1\/apply|\/1\/review/);
});

test('conflicting suggested type preselects the current type so ownership can still be applied safely',()=>{
  const output=render({query:{},session:{csrf:'token'}},{inquiry:{inquiry_id:'8',message:'Fictional offer',inquiry_type:'donor',giving_range_code:'100-499',pillars:['education']},enabled:true,owners,
    runs:[{draft_id:'1',created_at:new Date(),result:{...good,type:'business'}}]});
  assert.match(output,/<option selected value="donor">Donor/);assert.match(output,/so you can still assign an owner/);
  assert.match(output,/AI suggested: Business/);
});

test('spam or uncategorized inquiries can have no applicable pillar',()=>{assert.deepEqual(ai.validate({...good,type:'other',pillars:[],spam:true,owner:null},owners).pillars,[]);});

