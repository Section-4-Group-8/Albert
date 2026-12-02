const inquiryForm = document.querySelector('#inquiry-form');
const inquiryFields = document.querySelector('#inquiry-fields');
const inquiryStatus = document.querySelector('#inquiry-status');
const inquirySubmit = document.querySelector('#inquiry-submit');
const requestedType = new URLSearchParams(window.location.search).get('type');
const inquiryType = Object.hasOwn(window.srcaFields.choices.types, requestedType) ? requestedType : '';
window.srcaFields.attach(inquiryFields, { inquiry_type: inquiryType });
inquirySubmit.disabled = false;

inquiryForm.addEventListener('submit', async event => {
  event.preventDefault();
  inquirySubmit.disabled = true;
  inquiryStatus.textContent = 'Sending your inquiry…';
  try {
    const body = window.srcaFields.read(inquiryForm);
    const response = await fetch('/api/inquiries', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'The inquiry could not be sent. Please try again.');
    }
    inquiryForm.reset();
    inquiryFields.dispatchEvent(new Event('input'));
    inquiryStatus.textContent = 'Thank you. SRCA received your inquiry.';
  } catch (error) {
    inquiryStatus.textContent = error.message;
  } finally {
    inquirySubmit.disabled = false;
  }
});

