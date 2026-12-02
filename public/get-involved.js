const inquiryForm = document.querySelector('#inquiry-form');
const inquiryType = inquiryForm.elements.type;
const givingRange = inquiryForm.querySelector('#giving-range');

for (const group of inquiryForm.querySelectorAll('[data-required-selection]')) {
  const boxes = Array.from(group.querySelectorAll('input[type="checkbox"]'));
  const validate = () => {
    const hasSelection = boxes.some(box => box.checked);
    boxes[0].setCustomValidity(hasSelection ? '' : group.dataset.requiredSelection);
  };
  group.addEventListener('change', validate);
  window.addEventListener('pageshow', validate);
  validate();
}

if (givingRange) {
  const updateGivingRange = () => {
    const isDonor = inquiryType.value === 'donor';
    givingRange.hidden = !isDonor;
    inquiryForm.elements.giving.disabled = !isDonor;
  };
  inquiryType.addEventListener('change', updateGivingRange);
  window.addEventListener('pageshow', updateGivingRange);
  updateGivingRange();
}
