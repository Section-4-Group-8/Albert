const inquiryType = document.querySelector('#inquiry-type');
const inquiryPrompt = document.querySelector('#inquiry-prompt');
const givingRange = document.querySelector('#giving-range');
const defaultPrompt = inquiryPrompt.textContent;
const prompts = new Map([
  ['donor', "Tell us which programs interest you and what kind of support you'd like to discuss."],
  ['university', 'Describe your program, the partnership you have in mind, and your timeline.'],
  ['business', "Tell us what your business does and how you'd like to collaborate with SRCA."],
]);

function updateInquiry() {
  inquiryPrompt.textContent = prompts.get(inquiryType.value) || defaultPrompt;
  if (givingRange) {
    givingRange.hidden = inquiryType.value !== 'donor';
    givingRange.querySelector('select').disabled = givingRange.hidden;
  }
}

inquiryType.addEventListener('change', updateInquiry);
updateInquiry();
