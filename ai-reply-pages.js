const { staffAccess, checkCsrf } = require('./project-auth');
const { requirePermission } = require('./staff-permissions');
const { staffPage } = require('./admin-pages');
const { escapeHtml:h } = require('./site-data');
const { id } = require('./crm/rules');
const data = require('./ai-replies');
const root='/admin/inquiries';
const token=req=>'<input type="hidden" name="csrf" value="'+h(req.session.csrf)+'">';
const notice=error=>error?'<p class="staff-notice" role="alert">'+h(error)+'</p>':'';

function render(req,model,error) {
  const base=root+'/'+model.inquiry.inquiry_id+'/replies';
  return notice(error)+'<p><a href="/admin/crm">Back to CRM</a> · <a href="'+root+'/'+h(model.inquiry.inquiry_id)+'/triage">AI classification</a></p>'+
    '<h2>Inquiry '+h(model.inquiry.inquiry_id)+'</h2><p>Original message — private; never automatically sent to Gemini:</p><blockquote>'+h(model.inquiry.message)+'</blockquote>'+
    '<p>Generate a first reply, edit it, and approve or reject it. Nothing is sent automatically. Approval records the draft; it does not mark this inquiry answered.</p>'+
    (req.query.saved?'<p role="status">Draft saved for staff review. No email was sent.</p>':'')+
    (req.query.reviewed?'<p role="status">Review recorded. No email was sent.</p>':'')+
    '<form method="post" action="'+base+'" class="staff-panel staff-stack">'+token(req)+
    '<label for="summary">Anonymized request and reply instructions (15–1600 characters)</label>'+
    '<p id="reply-privacy-help">Summarize the request and what the reply should cover. Remove names, contact details, beneficiary information, and private stories. No photos or attachments are sent. Free-tier provider data may be used for model improvement.</p>'+
    '<textarea id="summary" name="summary" rows="5" minlength="15" maxlength="1600" aria-describedby="reply-privacy-help" required>'+h(req.body?.summary || '')+'</textarea>'+
    '<p class="privacy-notice"><a href="/privacy" target="_blank" rel="noopener">Privacy policy (opens in a new tab)</a> explains how SRCA uses and protects this information.</p>'+
    '<label><input type="checkbox" name="privacy" value="yes" required> I reviewed these instructions: they contain no personal or beneficiary details and are approved for Gemini.</label>'+
    (model.enabled?'<button class="button">Generate reply draft</button>':'<p role="status">AI is disabled. You can write and send a reply manually through your usual email application.</p>')+
    '</form><h2>Reply draft history</h2>'+
    (model.runs.length?'':'<p>No AI reply drafts yet.</p>')+
    model.runs.map(run=>{
      const editing=String(req.params?.draft)===String(run.draft_id) && req.body?.decision==='approve';
      const subject=editing?req.body.subject:run.result.subject;
      const body=editing?req.body.reply:run.result.body;
      const accepted=run.override_detail?.accepted;
      const intro='<section class="staff-panel staff-stack"><h3>Draft '+h(run.draft_id)+'</h3><p>'+h(run.model_identifier)+' · '+h(run.created_at.toISOString?.() || run.created_at)+'</p>'+
        (run.stale?'<p role="status">The inquiry or recipient changed. Generate a fresh draft before approving or opening an email.</p>':'');
      if (run.decision) return intro+'<p>Review: '+h(run.decision)+'</p>'+
        '<details><summary>Original AI suggestion</summary><h4>'+h(run.result.subject)+'</h4><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+h(run.result.body)+'</pre></details>'+
        (accepted?'<h4>Approved subject</h4><p>'+h(accepted.subject)+'</p><h4>Approved reply</h4><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+h(accepted.body)+'</pre>'+
          (run.stale?'':'<p><a class="button" href="'+base+'/'+h(run.draft_id)+'/email">Prepare approved email</a></p>'):'<p>This suggestion was rejected.</p>')+'</section>';
      return intro+'<form method="post" action="'+base+'/'+h(run.draft_id)+'/review" class="staff-stack">'+token(req)+
        '<label for="subject-'+h(run.draft_id)+'">Subject</label><input id="subject-'+h(run.draft_id)+'" name="subject" maxlength="120" value="'+h(subject)+'" required>'+
        '<label for="reply-'+h(run.draft_id)+'">Reply — review and edit before approval</label><textarea id="reply-'+h(run.draft_id)+'" name="reply" rows="12" minlength="20" maxlength="3000" required>'+h(body)+'</textarea>'+
        '<p>Check accuracy, tone, personal details, and any commitments. Approval saves your reviewed version without sending it.</p>'+
        '<button class="button" name="decision" value="approve"'+(run.stale?' disabled':'')+'>Approve draft</button>'+
        '<button class="button" name="decision" value="reject" formnovalidate>Reject draft</button></form></section>';
    }).join('');
}
function renderEmail(draft) {
  const uri='mailto:'+encodeURIComponent(draft.recipient)+'?subject='+encodeURIComponent(draft.subject)+'&body='+encodeURIComponent(draft.body);
  return '<p><a href="/admin/crm">Back to CRM</a></p><p>This approved draft has not been sent. Open your email application, verify the recipient and message, and send it there. You can also select and copy the subject and message below.</p>'+
    '<p><strong>To:</strong> '+h(draft.recipient)+'</p><p><a class="button" href="'+h(uri)+'">Open email draft</a></p>'+
    '<label for="approved-subject">Approved subject</label><input id="approved-subject" readonly value="'+h(draft.subject)+'">'+
    '<label for="approved-reply">Approved reply</label><textarea id="approved-reply" rows="14" readonly>'+h(draft.body)+'</textarea>'+
    '<p>Opening the email draft does not confirm delivery or mark the inquiry answered in CRM. Update CRM after you actually send your reply.</p>';
}
function registerAiReplyRoutes(app,layout) {
  const guards=[staffAccess,requirePermission('crm.manage')];
  const route=root+'/:id/replies';
  const page=(req,res,model,error)=>res.send(staffPage(layout,req,'AI reply drafts',render(req,model,error),'/admin/crm'));
  app.get(route,...guards,async(req,res)=>page(req,res,await data.read(id(req.params.id))));
  app.post(route,...guards,checkCsrf,async(req,res)=>{
    const inquiry=id(req.params.id);
    try {await data.generate(inquiry,req.body,req.staffId);res.redirect(303,root+'/'+inquiry+'/replies?saved=1');}
    catch(error) {
      if (![400,409,429,503].includes(error.status)) throw error;
      page(req,res.status(error.status),await data.read(inquiry),error.message);
    }
  });
  app.post(route+'/:draft/review',...guards,checkCsrf,async(req,res)=>{
    const inquiry=id(req.params.id);
    try {await data.review(inquiry,id(req.params.draft),req.body,req.staffId);res.redirect(303,root+'/'+inquiry+'/replies?reviewed=1');}
    catch(error) {
      if (![400,409].includes(error.status)) throw error;
      page(req,res.status(error.status),await data.read(inquiry),error.message);
    }
  });
  app.get(route+'/:draft/email',...guards,async(req,res)=>{
    const draft=await data.emailDraft(id(req.params.id),id(req.params.draft));
    res.send(staffPage(layout,req,'Approved reply email',renderEmail(draft),'/admin/crm'));
  });
}
module.exports={registerAiReplyRoutes,render,renderEmail};
