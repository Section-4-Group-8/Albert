const decision = document.querySelector('[data-review-decision]');

if (decision) {
  const approval = document.querySelector('[data-approval]');
  const milestones = approval.querySelector('[data-milestone-list]');
  const template = approval.querySelector('[data-milestone-template]');
  const add = approval.querySelector('[data-add-milestone]');
  const remove = approval.querySelector('[data-remove-milestone]');

  function refresh() {
    const isApproval = decision.value === 'approved';
    approval.hidden = !isApproval;
    approval.disabled = !isApproval;
    approval.querySelectorAll('[data-required]').forEach(control => { control.required = isApproval; });
    add.disabled = milestones.childElementCount >= 10;
    remove.disabled = milestones.childElementCount <= 1;
  }

  add.addEventListener('click', () => {
    milestones.append(template.content.cloneNode(true));
    milestones.lastElementChild.querySelector('input').focus();
    refresh();
  });
  remove.addEventListener('click', () => {
    if (milestones.childElementCount > 1) milestones.lastElementChild.remove();
    refresh();
  });
  decision.addEventListener('change', refresh);
  refresh();
}
