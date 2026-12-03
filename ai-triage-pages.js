const { staffAccess, checkCsrf } = require('./project-auth');
const { requirePermission } = require('./staff-permissions');
const { staffPage } = require('./admin-pages');
const { escapeHtml:h } = require('./site-data');
const { id, types, pillars } = require('./crm/rules');
const data = require('./ai-triage');
const root = '/admin/inquiries';
const labels = {
  donor:'Donor', funder:'Funder', university:'University', business:'Business', volunteer_mentor:'Volunteer or mentor', other:'Other',
  education:'Education', basic_human_needs:'Basic human needs', job_creation:'Job creation',
  high:'High fit', medium:'Medium fit', low:'Low fit', unknown:'Not enough information',
  new:'New', contacted:'Contacted', in_conversation:'In conversation', partner_donor:'Partner / donor', closed:'Closed',
};
const token = req => `<input type="hidden" name="csrf" value="${h(req.session.csrf)}">`;
const label = value => h(labels[value] || value || 'None');
const options = (items, selected) => items.map(v=>`<option${v===selected?' selected':''} value="${h(v)}">${label(v)}</option>`).join('');
const date = value => {
  const d = new Date(value);
  return Number.isNaN(d.valueOf()) ? '' : h(new Intl.DateTimeFormat('en-SB', {dateStyle:'medium',timeStyle:'short',timeZone:'Pacific/Guadalcanal'}).format(d)) + ' (Solomon Islands)';
};
function ownerName(model, value) {
  if (!value) return 'Unassigned';
  const staff = [...(model.owners || []), ...(model.staff || [])].find(s => String(s.staff_id) === String(value));
  return h(staff?.email_display || 'Former staff member');
}
const pillarNames = values => values?.length ? values.map(label).join(' · ') : 'None suggested';
function facts(model, result) {
  return `<dl class="triage-facts"><div><dt>Inquiry type</dt><dd>${label(result.type)}</dd></div>
    <div><dt>Pillars</dt><dd>${pillarNames(result.pillars)}</dd></div>
    <div><dt>Owner</dt><dd>${ownerName(model,result.owner)}</dd></div>
    <div><dt>Program fit</dt><dd>${label(result.value)}</dd></div>
    <div><dt>Spam assessment</dt><dd>${result.spam ? 'Flagged for staff review' : 'Not flagged'}</dd></div></dl>`;
}
function reviewForm(req,model,run,url,legacy) {
  const r = legacy ? run.override_detail.accepted : run.result;
  const field = `draft-${run.draft_id}`;
  const current = model.inquiry;
  const typeConflict = (r.type !== 'university' && (current.university_name != null || current.program_name != null))
    || (!['donor','funder'].includes(r.type) && current.giving_range_code != null);
  const selected = req.body?.draft === String(run.draft_id) ? {
    ...r,type:req.body.type,pillars:[req.body.pillars || []].flat(),owner:req.body.owner || null,value:req.body.value,spam:req.body.spam === 'yes',
  } : {...r,type:typeConflict?current.inquiry_type:r.type};
  const eligible = model.owners.some(o => String(o.staff_id) === String(selected.owner));
  return `<form method="post" action="${url}/${h(run.draft_id)}/${legacy?'apply':'review'}" class="triage-review">${token(req)}
    <input type="hidden" name="draft" value="${h(run.draft_id)}">
    ${typeConflict ? `<p class="staff-notice">The suggested type conflicts with saved giving-range or university details. The current type, ${label(current.inquiry_type)}, is preselected so you can still assign an owner and update pillars. Change the type separately in CRM if needed.</p>`:''}
    <div class="triage-comparison-head"><span>Current CRM value</span><span>Your reviewed choice</span></div>
    <div class="triage-row"><div><strong>Inquiry type</strong><p>${label(current.inquiry_type)}</p></div>
      <div class="staff-field"><label for="${field}-type">Reviewed inquiry type</label><select id="${field}-type" name="type">${options(types,selected.type)}</select><small>AI suggested: ${label(run.result.type)}</small></div></div>
    <div class="triage-row"><div><strong>Pillars</strong><p>${pillarNames(current.pillars)}</p></div>
      <fieldset class="triage-pillars"><legend>Reviewed pillars</legend>${pillars.map(p=>`<label class="staff-check"><input type="checkbox" name="pillars" value="${p}"${selected.pillars.includes(p)?' checked':''}>${label(p)}</label>`).join('')}
      <small>If none apply, current CRM pillars are kept; your review records no suggested pillars.</small></fieldset></div>
    <div class="triage-row"><div><strong>Assigned owner</strong><p>${ownerName(model,current.owner_id)}</p></div>
      <div class="staff-field"><label for="${field}-owner">Assign an owner</label><select id="${field}-owner" name="owner">
        <option value=""${selected.owner?'':' selected'}>Leave unassigned</option>
        ${selected.owner && !eligible ? `<option value="${h(selected.owner)}" selected disabled>${ownerName(model,selected.owner)} — no longer eligible; choose another</option>`:''}
        ${model.owners.map(o=>`<option value="${h(o.staff_id)}"${String(o.staff_id)===String(selected.owner)?' selected':''}>${h(o.email_display)} · ${h(o.role === 'admin'?'Admin':'Editor')} · ${h(o.assigned)} open records</option>`).join('')}</select>
        <small>AI suggested: ${ownerName(model,run.result.owner)}. You choose who is assigned.</small></div></div>
    <div class="triage-owner-note"><strong>Ownership is shared.</strong> This changes the contact’s CRM record and the owner shown on its linked inquiries. A changed owner receives the standard assignment notification.</div>
    <div class="triage-assessments"><div class="staff-field"><label for="${field}-fit">Program fit</label><select id="${field}-fit" name="value">${options(data.values,selected.value)}</select><small>Fit with SRCA’s programs. Saved in review history.</small></div>
      <label class="staff-check"><input type="checkbox" name="spam" value="yes"${selected.spam?' checked':''}> Flag as suspected spam in review history</label></div>
    <p class="triage-help">Approval updates type, selected pillars and owner. Status stays ${label(current.status)}. Spam and fit are assessments; they do not close or delete the inquiry. Existing giving-range and university details are protected; incompatible type changes must be handled in CRM first.</p>
    ${run.stale ? '<p class="staff-notice" role="alert">The inquiry or CRM record changed after this suggestion. Generate a fresh suggestion or update CRM manually. This suggestion cannot be applied.</p>':''}
    <div class="triage-actions"><button class="button" name="decision" value="approve"${run.stale?' disabled':''}>${legacy?'Apply reviewed choices to CRM':'Approve &amp; update CRM'}</button>
      ${legacy?'':'<button class="button triage-secondary" name="decision" value="reject" formnovalidate>Reject suggestion</button>'}</div>
  </form>`;
}
function historyCard(req,model,run,url) {
  const applied = run.application;
  const accepted = applied?.accepted || run.override_detail?.accepted;
  const legacy = !!run.decision && run.decision !== 'rejected' && !applied && !!accepted;
  const status = applied ? 'Applied to CRM' : legacy ? 'Review saved · CRM not updated' : run.decision === 'rejected' ? 'Rejected · CRM unchanged' : 'Awaiting review';
  return `<article class="triage-card"><header class="triage-card-heading"><div><h3>Suggestion ${h(run.draft_id)}</h3><p>${date(run.created_at)}</p></div>
    <span class="triage-badge${applied?' triage-applied':''}">${status}</span></header>
    <div class="triage-reason"><strong>AI’s assessment</strong><p>${h(run.result.reason)}</p></div>
    ${run.decision ? `<div class="triage-history-grid"><section><h4>Original AI suggestion</h4>${facts(model,run.result)}</section>
      ${accepted ? `<section><h4>${applied?'Choices applied to CRM':'Staff’s reviewed choices'}</h4>${facts(model,accepted)}</section>`:'<p>The reviewer rejected this suggestion. No CRM fields were changed.</p>'}</div>
      <div class="triage-reviewer"><p>Reviewed by ${ownerName(model,run.reviewer_id)}${run.reviewed_at?' · '+date(run.reviewed_at):''}${run.decision==='edited'?' · With staff edits':''}</p>
      ${applied ? `<p>Applied by ${ownerName(model,applied.actor_id)} · ${date(run.applied_at)}. Status stayed ${label(applied.after.status)}.${applied.pillars_retained?' Existing CRM pillars were retained because no pillar was selected.':''}</p><p>These are historical choices; the current CRM values are shown above.</p>`:''}</div>`:''}
    ${legacy ? '<p class="staff-notice">This older approval only saved a review. Check the choices below and apply them to assign the CRM owner. No new AI request is needed.</p>':''}
    ${!run.decision || legacy ? reviewForm(req,model,run,url,legacy):''}
    <details class="triage-provider"><summary>AI source</summary><p>${h(run.model_identifier)}. AI suggestions require staff review.</p></details>
  </article>`;
}
function render(req, model, error) {
  const inquiry = model.inquiry;
  const url = `${root}/${inquiry.inquiry_id}/triage`;
  return `<div class="triage-workspace">${error ? `<p class="staff-notice" role="alert">${h(error)}</p>` : ''}
    <nav class="triage-links" aria-label="Inquiry navigation"><a href="/admin/crm">← Back to CRM</a><a href="${root}/${h(inquiry.inquiry_id)}/replies">AI reply drafts</a></nav>
    <div class="staff-heading"><div><p class="triage-eyebrow">Inquiry ${h(inquiry.inquiry_id)}</p><h2>Review the AI suggestion</h2><p>Compare the choices, select an owner, then update CRM.</p></div><span class="triage-badge">Staff review required</span></div>
    ${req.query.saved ? '<p class="staff-notice" role="status">Suggestion ready. Review it below; nothing has been applied yet.</p>':''}
    ${req.query.applied ? '<p class="staff-notice" role="status">Your choices were applied to CRM. The current owner is shown below. <a href="/admin/crm">View the updated CRM</a>.</p>':''}
    ${req.query.reviewed ? '<p class="staff-notice" role="status">Suggestion rejected. CRM values and ownership were unchanged.</p>':''}
    <ol class="triage-steps" aria-label="Classification steps"><li>1. Prepare a summary</li><li>2. Review suggestions</li><li>3. Update CRM</li></ol>
    <div class="triage-layout"><aside class="triage-sidebar"><section class="triage-card triage-reference"><h3>The inquiry</h3><p class="triage-eyebrow">Private · Staff only</p><blockquote>${h(inquiry.message)}</blockquote>
      <dl class="triage-facts"><div><dt>Current owner</dt><dd>${ownerName(model,inquiry.owner_id)}</dd></div><div><dt>Type</dt><dd>${label(inquiry.inquiry_type)}</dd></div><div><dt>Pillars</dt><dd>${pillarNames(inquiry.pillars)}</dd></div><div><dt>Status</dt><dd>${label(inquiry.status)}</dd></div></dl>
      <p class="triage-help">The original message and contact details are never automatically sent to Gemini.</p></section>
    <details class="triage-card triage-prepare"${model.runs.length && !req.body?.summary?'':' open'}><summary>Prepare a ${model.runs.length?'new ':''}suggestion</summary>
      <form method="post" action="${url}" class="staff-stack">${token(req)}<div class="staff-field"><label for="summary">Anonymized summary for Gemini</label>
      <textarea id="summary" name="summary" rows="5" minlength="15" maxlength="1600" required aria-describedby="summary-help">${h(req.body?.summary || '')}</textarea>
      <small id="summary-help">15–1600 characters. Remove names, contact details, beneficiary information and private stories. No photos or attachments are sent. Free-tier provider data may be used for model improvement.</small></div>
      <p class="privacy-notice"><a href="/privacy" target="_blank" rel="noopener">Privacy policy (opens in a new tab)</a> explains how SRCA uses and protects this information.</p>
      <label class="staff-check"><input type="checkbox" name="privacy" value="yes" required> I reviewed the summary: it contains no personal or beneficiary details and is approved for Gemini.</label>
      ${model.enabled ? '<button class="button">Generate suggestion</button>':'<p role="status">AI is disabled. Continue manually in CRM.</p>'}</form></details>
    <details class="triage-card triage-workload"><summary>How are owners suggested?</summary><p>Gemini sees eligible staff IDs, admin/editor roles and counts of assigned CRM records whose status is not Closed. It considers role and workload; there is no fixed scoring formula or guarantee it picks the lightest workload.</p>
      <p>Expertise, availability, capacity and performance are not used. Staff names and emails are not sent to Gemini.</p><ul>${model.owners.map(o=>`<li><strong>${h(o.email_display)}</strong><span>${h(o.role)} · ${h(o.assigned)} open records</span></li>`).join('')}</ul></details></aside>
    <section class="triage-history" aria-label="Classification review and history"><h2>Classification history</h2>${model.runs.length?model.runs.map(run=>historyCard(req,model,run,url)).join(''):'<div class="triage-card"><h3>Ready when you are</h3><p>Prepare a privacy-reviewed summary to generate the first suggestion, or classify this inquiry manually in CRM.</p></div>'}</section></div></div>`;
}
function registerAiTriage(app,layout) {
  const guards = [staffAccess,requirePermission('crm.manage')];
  const route = root + '/:id/triage';
  const send = (req,res,model,error) => res.send(staffPage(layout,req,'AI inquiry classification',render(req,model,error),'/admin/crm','<link rel="stylesheet" href="/ai-triage.css">'));
  const failure = async(req,res,error) => {
    if (![400,409,429,503].includes(error.status)) throw error;
    return send(req,res.status(error.status),await data.read(id(req.params.id)),error.message);
  };
  app.get(route,...guards,async(req,res)=>send(req,res,await data.read(id(req.params.id))));
  app.post(route,...guards,checkCsrf,async(req,res)=>{
    const inquiryId=id(req.params.id);
    try { await data.generate(inquiryId,req.body,req.staffId);res.redirect(303,`${root}/${inquiryId}/triage?saved=1`); }
    catch(error) { await failure(req,res,error); }
  });
  app.post(route+'/:draft/review',...guards,checkCsrf,async(req,res)=>{
    const inquiryId=id(req.params.id);
    try { await data.review(inquiryId,id(req.params.draft),req.body,req.staffId);
      res.redirect(303,`${root}/${inquiryId}/triage?${req.body.decision==='approve'?'applied':'reviewed'}=1`);
    } catch(error) { await failure(req,res,error); }
  });
  app.post(route+'/:draft/apply',...guards,checkCsrf,async(req,res)=>{
    const inquiryId=id(req.params.id);
    try { await data.applyReviewed(inquiryId,id(req.params.draft),req.body,req.staffId);res.redirect(303,`${root}/${inquiryId}/triage?applied=1`); }
    catch(error) { await failure(req,res,error); }
  });
}
module.exports={registerAiTriage,render};
