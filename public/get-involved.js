const inquiryForm = document.querySelector('#inquiry-form');
const inquiryType = document.querySelector('#inquiry-type');
const inquiryPrompt = document.querySelector('#inquiry-prompt');
const inquiryStatus = document.querySelector('#inquiry-status');
const inquiryPrompts = new Map([
  ['donor', 'Tell us which programs interest you and what kind of support you’d like to discuss.'],
  ['university', 'Describe your program, the type of student or research partnership you have in mind, and your timeline.'],
  ['business', 'Tell us what your business does and how you’d like to collaborate with SRCA.'],
]);
const defaultInquiryPrompt = inquiryPrompt.textContent;

function updateInquiryPrompt() {
  inquiryPrompt.textContent = inquiryPrompts.get(inquiryType.value) || defaultInquiryPrompt;
}

inquiryForm.addEventListener('submit', event => {
  event.preventDefault();
  const fields = new FormData(inquiryForm);
  if (!fields.get('name').trim() || !fields.get('message').trim()) {
    inquiryStatus.textContent = 'Enter your name and a message to check the example inquiry.';
    return;
  }
  inquiryStatus.textContent = 'Your example inquiry is complete. Nothing was sent or saved.';
});
inquiryForm.addEventListener('input', () => { inquiryStatus.textContent = ''; });
inquiryType.addEventListener('change', updateInquiryPrompt);
updateInquiryPrompt();
inquiryForm.querySelector('fieldset').disabled = false;
