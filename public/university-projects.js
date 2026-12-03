const format = new Intl.NumberFormat('en-SB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
for (const form of document.querySelectorAll('[data-budget]')) {
  const amount = form.elements.milestoneAmount;
  const output = form.querySelector('output');
  const current = Math.round(Number(form.dataset.budget) * 100);
  const previous = Math.round(Number(form.dataset.previous) * 100);
  function updateBudget() {
    output.hidden = !amount.validity.valid;
    if (output.hidden) return;
    const change = Math.round(amount.valueAsNumber * 100) - previous;
    output.value = 'Project funding after saving ' + form.dataset.currency + ' ' + format.format((current + change) / 100);
  }
  amount.addEventListener('input', updateBudget);
  updateBudget();
}
