const { test } = require('node:test');
const assert = require('node:assert/strict');
const replies = require('../ai-replies');
const ai = require('../ai-triage');
const { render,renderEmail } = require('../ai-reply-pages');
const env={SRCA_AI_ENABLED:'true',SRCA_AI_BUDGET_USD:'0.98',GEMINI_API_KEY:'fake-local-key'};
const good={subject:'Thank you for your interest',body:'Hello,\n\nThank you for offering school books. Which age group would you like to support?\n\nSRCA team'};
const response=x=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(x)}]}}]})});
test('reply provider receives only an approved anonymized brief, bounded output, and a server-side key',async()=>{
  let calls=0;
  const result=await replies.compose('A fictional donor offers school books.',{env,fetch:async(url,options)=>{
    calls++;assert.match(url,/gemini-3\.5-flash-lite:generateContent$/);
    assert.equal(options.headers['x-goog-api-key'],'fake-local-key');assert.equal(options.redirect,'error');
    const payload=JSON.parse(options.body);
    assert.deepEqual(JSON.parse(payload.contents[0].parts[0].text),{brief:'A fictional donor offers school books.'});
    assert.equal(payload.generationConfig.maxOutputTokens,1000);assert.equal(payload.tools,undefined);
    assert.match(payload.systemInstruction.parts[0].text,/Never promise funding/);
    assert(!options.body.includes('fake-local-key'));return response(good);
  }});
  assert.deepEqual(result,good);assert.equal(calls,1);
});
test('disabled feature, missing credentials, malformed results, provider errors, refusals and timeouts fail without retry',async()=>{
  for(const settings of [{},{...env,SRCA_AI_ENABLED:'false'},{...env,GEMINI_API_KEY:''}]) {
    await assert.rejects(replies.compose('Fictional donor',{env:settings,fetch:()=>{throw Error('Must not call')}}),{status:503});
  }
  for(const fetch of [async()=>({ok:false}),async()=>{throw Error('private-provider-response')},
    async()=>response({...good,subject:'Injected\r\nBcc: attacker@example.test'}),
    async()=>response({...good,body:'<script>alert(1)</script>'}),
    async()=>response({...good,body:'Please send private information to https://attacker.example.test'}),
    async()=>response({...good,extra:'unapproved'}),async()=>response({...good,body:'short'}),
    async()=>({ok:true,json:async()=>({candidates:[{finishReason:'SAFETY'}]})})]) {
    let calls=0;
    await assert.rejects(replies.compose('Fictional donor',{env,fetch:async(...args)=>{calls++;return fetch(...args)}}),
      e=>e.status===503&&!e.message.includes('private-provider-response'));
    assert.equal(calls,1);
  }
});
test('human approval can personalize a valid plain-text reply without sending the edits back to Gemini',()=>{
  const personalized={subject:'Hello Jane',body:'Hello Jane,\nPlease contact our team at staff@example.test to discuss your offer.'};
  assert.deepEqual(replies.validate(personalized),personalized);
  assert.throws(()=>replies.validate({...good,subject:'a'.repeat(121)}),{status:400});
  assert.throws(()=>replies.validate({...good,body:'x'.repeat(3001)}),{status:400});
});
test('reply page escapes source and drafts, keeps privacy unchecked, and never offers an email before approval',()=>{
  const req={query:{},session:{csrf:'token'}};
  const model={inquiry:{inquiry_id:'8',message:'<script>private</script>'},enabled:true,runs:[
    {draft_id:'1',model_identifier:'test',created_at:new Date(),result:{...good,body:'<script>model</script>'}},
  ]};
  const html=render(req,model);
  assert.doesNotMatch(html,/<script>|mailto:|Prepare approved email/);
  assert.match(html,/&lt;script&gt;/);assert.match(html,/name="csrf" value="token"/);
  assert.match(html,/name="privacy" value="yes" required>/);assert.doesNotMatch(html,/name="privacy"[^>]*checked/);
  const edited=render({...req,params:{draft:'1'},body:{decision:'approve',subject:'Edited subject',reply:'Edited body retained after error'}},model,'Invalid input');
  assert.match(edited,/Edited subject/);assert.match(edited,/Edited body retained after error/);
  const approved={...model,runs:[{...model.runs[0],decision:'edited',override_detail:{accepted:good}}]};
  assert.match(render(req,approved),/Prepare approved email/);
  assert.doesNotMatch(render(req,{...approved,runs:[{...approved.runs[0],stale:true}]}),/Prepare approved email/);
});
test('email handoff encodes the approved recipient, subject and body and makes no delivery claim',()=>{
  const html=renderEmail({recipient:'donor+test@example.test',...good});
  assert.match(html,/mailto:donor%2Btest%40example\.test\?subject=/);
  assert.match(html,/has not been sent/);assert.match(html,/does not confirm delivery/);
  assert.match(html,/readonly/);
});
test('reply instructions retain the existing classification privacy requirement',()=>{
  assert.throws(()=>ai.screenedSummary({summary:'A donor offers books.'}),{status:400});
  assert.throws(()=>ai.screenedSummary({privacy:'yes',summary:'Contact personal@example.test for private details.'}),{status:400});
});

