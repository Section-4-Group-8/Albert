(() => {
  for (const button of document.querySelectorAll('[data-user-action]')) {
    const dialog = document.getElementById(button.dataset.userAction);
    const form = dialog.querySelector('form');
    button.addEventListener('click', () => dialog.showModal());
    dialog.querySelector('[data-user-cancel]').addEventListener('click', () => dialog.close());
    const submit = form.querySelector('[type="submit"]');
    dialog.addEventListener('close', () => {
      form.reset();
      submit.disabled = false;
    });
    form.addEventListener('submit', () => { submit.disabled = true; });
    window.addEventListener('pageshow', event => {
      if (event.persisted && dialog.open) dialog.close();
    });
  }
})();
