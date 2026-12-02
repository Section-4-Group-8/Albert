const { staffAccess, checkCsrf } = require('./project-auth');
const { requirePermission } = require('./staff-permissions');
const { staffPage } = require('./admin-pages');
const { escapeHtml:h } = require('./site-data');
const { id, types, pillars } = require('./crm/rules');
const data = require('./ai-triage');
const root = '/admin/inquiries';
const token = req => `<input type="hidden" name="csrf" value="${h(req.session.csrf)}">`;
const options = (items, selected) => items.map(v=>`<option${v===selected?' selected':''} value="${h(v)}">${h(v)}</option>`).join('');
function render(req, model, error) {
  const inquiryId = model.inquiry.inquiry_id;
  const url = `${root}/${inquiryId}/triage`;
  return `${error ? `<p class="staff-notice" role="alert">${h(error)}</p>` : ''}<p><a href="/admin/crm">Back to CRM</a></p><h2>Inquiry ${h(inquiryId)}</h2>
    <p>Message (private, never automatically sent to AI):</p><blockquote>${h(model.inquiry.message)}</blockquote>
    <p>AI suggests type, pillars, program fit, spam status, and owner. Staff must review every suggestion.
    Approved classifications are recorded here; use CRM to apply changes to the inquiry. AI never sends email or publishes.</p>
    ${req.query.saved ? '<p role="status">Classification saved for staff review.</p>':''}
    ${req.query.reviewed ? '<p role="status">Review recorded. No inquiry fields or ownership changed.</p>':''}
    <form method="post" action="${url}" class="staff-panel staff-stack">${token(req)}
      <label for="summary">Anonymized summary for Gemini (15–1600 characters)</label>
      <p>Rewrite the request without names, addresses, contact details, beneficiary information, or private stories.
      Send only what is needed to classify it. No photos or attachments are sent. Free-tier provider data may be used for model improvement.</p>
      <textarea id="summary" name="summary" rows="5" minlength="15" maxlength="1600" required>${h(req.body?.summary || '')}</textarea>
      <label><input type="checkbox" name="privacy" value="yes" required> I reviewed the summary: it contains no personal or beneficiary details and is approved for Gemini.</label>
      ${model.enabled ? '<button class="button">Generate suggestion</button>':'<p role="status">AI is disabled until its key and budget are configured. CRM remains available for manual classification.</p>'}
    </form><h2>Classification history</h2>${model.runs.length?'':'<p>No AI classifications yet.</p>'}
    ${model.runs.map(run=>{const r=run.result;return `<section class="staff-panel staff-stack"><h3>Suggestion ${h(run.draft_id)}</h3>
      <p>${h(run.model_identifier)} · ${h(run.created_at.toISOString?.() || run.created_at)}</p><p>${h(r.reason)}</p>
      ${run.decision ? `<p>Review: ${h(run.decision)}</p><pre>${h(JSON.stringify(run.override_detail?.accepted,null,2))}</pre>` : `<form method="post" action="${url}/${run.draft_id}/review" class="staff-stack">${token(req)}
        <label>Type <select name="type">${options(types,r.type)}</select></label>
        <fieldset><legend>Pillars</legend>${pillars.map(p=>`<label><input type="checkbox" name="pillars" value="${p}"${r.pillars.includes(p)?' checked':''}>${p}</label>`).join('')}</fieldset>
        <label>Program fit <select name="value">${options(data.values,r.value)}</select></label>
        <label><input type="checkbox" name="spam" value="yes"${r.spam?' checked':''}> Suspected spam (flag only; does not delete)</label>
        <label>Owner suggestion <select name="owner"><option value="">Unassigned</option>${model.owners.map(o=>`<option value="${h(o.staff_id)}"${String(o.staff_id)===r.owner?' selected':''}>${h(o.email_display)} (${h(o.role)})</option>`).join('')}</select></label>
        <p>Review and correct these suggestions before approving. Approval records your choices and any overrides; it does not apply them to CRM.</p>
        <button class="button" name="decision" value="approve">Approve classification</button>
        <button class="button" name="decision" value="reject" formnovalidate>Reject suggestion</button></form>`}</section>`;}).join('')}`;
}
function registerAiTriage(app,layout) {
  const guards = [staffAccess,requirePermission('crm.manage')];
  const route = root + '/:id/triage';
  app.get(route,...guards, async(req,res)=>res.send(staffPage(layout,req,'AI inquiry classification',render(req,await data.read(id(req.params.id))),'/admin/crm')));
  app.post(route,...guards,checkCsrf,async(req,res)=>{
    const inquiryId=id(req.params.id);
    try {
      await data.generate(inquiryId,req.body,req.staffId);
      res.redirect(303,`${root}/${inquiryId}/triage?saved=1`);
    } catch(error) {
      if (![400,409,429,503].includes(error.status)) throw error;
      const model=await data.read(inquiryId);res.status(error.status).send(staffPage(layout,req,'AI inquiry classification',render(req,model,error.message),'/admin/crm'));
    }
  });
  app.post(route+'/:draft/review',...guards,checkCsrf,async(req,res)=>{
    const inquiryId=id(req.params.id); await data.review(inquiryId,id(req.params.draft),req.body,req.staffId);
    res.redirect(303,`${root}/${inquiryId}/triage?reviewed=1`);
  });
}
module.exports={registerAiTriage,render};
