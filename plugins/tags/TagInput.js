export function createTagInput({ allTagsProvider, excludeIds = new Set(), dropDown = false, placeholder = '+ тег...', onPick }) {
  const wrap = document.createElement('div');
  wrap.className = 'tag-input-box';

  const row = document.createElement('div');
  row.className = 'tag-filter-row';

  const input = document.createElement('input');
  input.className = 'input';
  input.style.flex = '1';
  input.style.minWidth = '110px';
  input.placeholder = placeholder;

  const addBtn = document.createElement('button');
  addBtn.className = 'btn sm primary';
  addBtn.textContent = '+';

  const listEl = document.createElement('div');
  listEl.className = 'tag-suggestions' + (dropDown ? ' drop-down' : '');
  listEl.style.display = 'none';

  row.append(input, addBtn);
  wrap.append(row, listEl);

  async function renderSuggestions() {
    const q = input.value.trim().toLowerCase();
    const tags = await allTagsProvider();
    const matches = tags.filter((t) => !excludeIds.has(t.id) && (!q || t.name.toLowerCase().includes(q)));

    listEl.innerHTML = '';
    matches.slice(0, 20).forEach((t) => {
      const item = document.createElement('div');
      item.className = 'tag-suggestion-item';
      item.textContent = t.name;
      item.onmousedown = (e) => e.preventDefault();
      item.onclick = () => pick(t.name);
      listEl.appendChild(item);
    });

    const exact = tags.some((t) => t.name.toLowerCase() === q);
    if (q && !exact) {
      const createItem = document.createElement('div');
      createItem.className = 'tag-suggestion-item';
      createItem.textContent = `+ Создать «${input.value.trim()}»`;
      createItem.style.color = '#93c5fd';
      createItem.onmousedown = (e) => e.preventDefault();
      createItem.onclick = () => pick(input.value.trim());
      listEl.appendChild(createItem);
    }

    listEl.style.display = listEl.childNodes.length > 0 ? 'block' : 'none';
  }

  async function pick(name) {
    const clean = name.trim();
    if (!clean) return;
    input.value = '';
    listEl.style.display = 'none';
    await onPick(clean);
  }

  input.addEventListener('focus', renderSuggestions);
  input.addEventListener('input', renderSuggestions);
  input.addEventListener('blur', () => setTimeout(() => { listEl.style.display = 'none'; }, 150));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      pick(input.value);
    }
  });
  addBtn.onclick = () => pick(input.value);

  return wrap;
}
