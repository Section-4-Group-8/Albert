const menu = document.querySelector('.menu-toggle');
const navigation = document.querySelector('#primary-navigation');
const compactLayout = window.matchMedia('(max-width: 960px)');

function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  navigation.hidden = !open;
}

function updateLayout() {
  menu.hidden = !compactLayout.matches;
  setMenu(!compactLayout.matches);
}

menu.addEventListener('click', () => setMenu(navigation.hidden));

navigation.addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (link && compactLayout.matches) {
    setMenu(false);
    menu.focus({ preventScroll: true });
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && compactLayout.matches && !navigation.hidden) {
    setMenu(false);
    menu.focus();
  }
});

compactLayout.addEventListener('change', updateLayout);
updateLayout();
