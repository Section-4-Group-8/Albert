const newsletterDialog = document.getElementById('newsletter-signup');
const newsletterLink = document.querySelector('[data-newsletter-open]');

if (newsletterDialog?.showModal && newsletterLink) {
  newsletterLink.setAttribute('aria-haspopup', 'dialog');
  newsletterLink.setAttribute('aria-controls', newsletterDialog.id);
  newsletterLink.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    newsletterDialog.showModal();
    newsletterDialog.querySelector('input[type="email"]').focus();
  });
  newsletterDialog.addEventListener('close', () => newsletterLink.focus());
}
