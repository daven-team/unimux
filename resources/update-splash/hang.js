// The words come with the window (`window.hang`), and an answer is a link the app takes instead of loading it.
const words = window.hang ?? {};
document.documentElement.lang = words.language ?? 'en';
for (const id of ['title', 'detail', 'wait', 'reload']) document.getElementById(id).textContent = words[id] ?? '';
const answer = (what) => { location.search = `?answer=${what}`; };
for (const id of ['wait', 'reload']) document.getElementById(id).addEventListener('click', () => answer(id));
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer('wait'); });
document.getElementById('wait').focus();
