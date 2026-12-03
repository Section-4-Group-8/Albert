const plan = document.querySelector('[data-milestone-plan]');
if (plan) {
  const amounts = [...plan.querySelectorAll('[name="milestoneAmount"]')];
  const currency = plan.querySelector('[name="currency"]');
  const output = plan.querySelector('output');
  const format = new Intl.NumberFormat('en-SB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function updateBudget() {
    const total = amounts.reduce((sum, field) => sum + Math.round((field.valueAsNumber || 0) * 100), 0);
    output.value = 'Total planned funding ' + currency.value.toUpperCase() + ' ' + format.format(total / 100);
  }
  plan.addEventListener('input', updateBudget);
  output.hidden = false;
  updateBudget();
}
