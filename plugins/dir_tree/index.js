export const order = 5;

function ensureCss() {
  const id = 'myeco-dirtree-css';
  if (document.getElementById(id)) return;
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = 'https://app.local/plugins/dir_tree/dir_tree.css';
  document.head.appendChild(link);
}

export async function init(api) {
  ensureCss();
  const cachePath = `${api.config.pluginsPath}/dir_tree/cache.json`;
  const memCache = new Map();

  async function readCacheFile() {
    try {
      const ex = await api.native.call('fs.exists', { path: cachePath });
      if (ex.exists) {
        const res = await api.native.call('fs.readText', { path: cachePath });
        return JSON.parse(res.text || '{}');
      }
    } catch (_) {}
    return {};
  }

  async function writeCacheFile(obj) {
    try {
      await api.native.call('fs.writeText', { path: cachePath, text: JSON.stringify(obj) });
    } catch (_) {}
  }

  function buildTreeFromList(rootPath, dirItems) {
    const cleanRoot = rootPath.replace(/\/+$/, '');
    const rootNode = { name: '', relPath: '', path: cleanRoot, children: [] };
    const byRel = new Map([['', rootNode]]);

    const sorted = [...dirItems]
      .filter((d) => {
        const rel = d.path.slice(cleanRoot.length).replace(/^\/+/, '');
        if (!rel) return false;
        return !rel.split('/').some((seg) => seg.startsWith('.') || seg.endsWith('_files'));
      })
      .sort((a, b) => a.path.localeCompare(b.path));

    for (const d of sorted) {
      const rel = d.path.slice(cleanRoot.length).replace(/^\/+/, '');
      const parts = rel.split('/');
      let acc = '';
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const parentRel = acc;
        acc = acc ? `${acc}/${part}` : part;
        if (!byRel.has(acc)) {
          const node = {
            name: part,
            relPath: acc,
            path: `${cleanRoot}/${acc}`,
            children: []
          };
          byRel.set(acc, node);
          byRel.get(parentRel).children.push(node);
        }
      }
    }

    const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
    const sortRec = (node) => {
      node.children.sort((a, b) => collator.compare(a.name, b.name));
      node.children.forEach(sortRec);
    };
    sortRec(rootNode);
    return rootNode;
  }

  async function loadTree(rootPath, forceRefresh = false) {
    const cleanRoot = rootPath.replace(/\/+$/, '');
    if (!forceRefresh && memCache.has(cleanRoot)) {
      return memCache.get(cleanRoot);
    }

    if (!forceRefresh) {
      const all = await readCacheFile();
      if (all[cleanRoot]) {
        memCache.set(cleanRoot, all[cleanRoot]);
        return all[cleanRoot];
      }
    }

    const res = await api.native.call('fs.walk', {
      path: cleanRoot,
      onlyDirs: true,
      includeDirs: true,
      includeHidden: false,
      maxDepth: 12,
      maxItems: 20000
    });
    const tree = buildTreeFromList(cleanRoot, res.items || []);
    memCache.set(cleanRoot, tree);

    const all = await readCacheFile();
    all[cleanRoot] = tree;
    await writeCacheFile(all);
    return tree;
  }

  async function addPathToCache(rootPath, relPath) {
    const cleanRoot = rootPath.replace(/\/+$/, '');
    const cleanRel = relPath.replace(/^\/+|\/+$/g, '');
    if (!cleanRel) return;
    const tree = await loadTree(cleanRoot, false);
    let cur = tree;
    let acc = '';
    const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
    for (const part of cleanRel.split('/')) {
      acc = acc ? `${acc}/${part}` : part;
      let child = cur.children.find((c) => c.name === part);
      if (!child) {
        child = { name: part, relPath: acc, path: `${cleanRoot}/${acc}`, children: [] };
        cur.children.push(child);
        cur.children.sort((a, b) => collator.compare(a.name, b.name));
      }
      cur = child;
    }
    memCache.set(cleanRoot, tree);
    const all = await readCacheFile();
    all[cleanRoot] = tree;
    await writeCacheFile(all);
  }

  async function removePathFromCache(rootPath, relPath) {
    const cleanRoot = rootPath.replace(/\/+$/, '');
    const cleanRel = relPath.replace(/^\/+|\/+$/g, '');
    if (!cleanRel) return;
    const tree = await loadTree(cleanRoot, false);
    const parts = cleanRel.split('/');
    const targetName = parts.pop();
    let cur = tree;
    for (const part of parts) {
      const child = cur.children.find((c) => c.name === part);
      if (!child) return;
      cur = child;
    }
    cur.children = cur.children.filter((c) => c.name !== targetName);
    memCache.set(cleanRoot, tree);
    const all = await readCacheFile();
    all[cleanRoot] = tree;
    await writeCacheFile(all);
  }

  function createWidget({ rootPath, initialPath = '', onPathChange }) {
    const wrap = document.createElement('div');
    wrap.className = 'dt-wrap';

    const treeBox = document.createElement('div');
    treeBox.className = 'dt-tree-box';
    treeBox.innerHTML = '<div style="color:var(--muted);font-size:12px;padding:6px">Загрузка дерева папок...</div>';

    const inputRow = document.createElement('div');
    inputRow.className = 'dt-input-row';

    const pathInput = document.createElement('input');
    pathInput.className = 'input';
    pathInput.placeholder = 'Путь в архиве (>2 симв. для фильтра)...';
    pathInput.value = initialPath;

    const clearBtn = document.createElement('button');
    clearBtn.className = 'btn sm icon-btn';
    clearBtn.title = 'Сбросить путь';
    clearBtn.textContent = '✕';

    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'btn sm icon-btn';
    refreshBtn.title = 'Обновить дерево папок';
    refreshBtn.textContent = '↻';

    inputRow.append(pathInput, clearBtn, refreshBtn);
    wrap.append(treeBox, inputRow);

    let rootTree = null;
    let isFiltering = false;
    const expanded = new Set();
    const filterOverrides = new Map();

    function filterTree(node, queryLower) {
      const targetStr = queryLower.includes('/') ? node.relPath : node.name;
      const selfMatch = targetStr.toLowerCase().includes(queryLower);
      const matchedChildren = [];
      for (const ch of node.children) {
        const res = filterTree(ch, queryLower);
        if (res) matchedChildren.push(res);
      }
      if (selfMatch || matchedChildren.length > 0) {
        return {
          name: node.name,
          relPath: node.relPath,
          path: node.path,
          children: matchedChildren,
          allChildren: node.children,
          isFilteredNode: true
        };
      }
      return null;
    }

    function expandAncestors(relPath) {
      const parts = relPath.split('/').filter(Boolean);
      let acc = '';
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        expanded.add(acc);
      }
    }

    function renderNodes(nodes, parentEl, isFilterActive) {
      const selectedPath = pathInput.value.trim().replace(/^\/+|\/+$/g, '');
      nodes.forEach((displayNode) => {
        const allChildren = displayNode.allChildren || displayNode.children || [];
        const matchedChildren = displayNode.isFilteredNode ? (displayNode.children || []) : [];
        const hasChildren = allChildren.length > 0;
        const isOpen = isFilterActive
          ? (filterOverrides.has(displayNode.relPath)
              ? filterOverrides.get(displayNode.relPath)
              : matchedChildren.length > 0)
          : expanded.has(displayNode.relPath);

        const nodeEl = document.createElement('div');
        nodeEl.className = 'dt-node';

        const row = document.createElement('div');
        row.className = 'dt-row' + (displayNode.relPath === selectedPath ? ' selected' : '');

        const toggle = document.createElement('span');
        toggle.className = 'dt-toggle' + (hasChildren ? '' : ' leaf');
        toggle.textContent = hasChildren ? (isOpen ? '−' : '+') : '·';
        if (hasChildren) {
          toggle.onclick = (e) => {
            e.stopPropagation();
            if (isFilterActive) {
              filterOverrides.set(displayNode.relPath, !isOpen);
            } else {
              if (expanded.has(displayNode.relPath)) expanded.delete(displayNode.relPath);
              else expanded.add(displayNode.relPath);
            }
            renderTree();
          };
        }

        const label = document.createElement('span');
        label.className = 'dt-label';
        label.textContent = displayNode.name;
        label.onclick = (e) => {
          e.stopPropagation();
          isFiltering = false;
          filterOverrides.clear();
          expandAncestors(displayNode.relPath);
          pathInput.value = displayNode.relPath;
          onPathChange?.(displayNode.relPath);
          renderTree();
        };

        row.append(toggle, label);
        nodeEl.appendChild(row);

        if (hasChildren && isOpen) {
          const childrenEl = document.createElement('div');
          childrenEl.className = 'dt-children';
          const nextNodes = isFilterActive
            ? (matchedChildren.length > 0 ? matchedChildren : allChildren)
            : allChildren;
          renderNodes(nextNodes, childrenEl, isFilterActive);
          nodeEl.appendChild(childrenEl);
        }

        parentEl.appendChild(nodeEl);
      });
    }

    function renderTree() {
      treeBox.innerHTML = '';
      if (!rootTree) return;
      const raw = pathInput.value.trim();
      const isFilterActive = isFiltering && raw.length > 2;
      const queryLower = isFilterActive ? raw.toLowerCase() : '';
      const nodesToRender = queryLower
        ? rootTree.children.map((ch) => filterTree(ch, queryLower)).filter(Boolean)
        : rootTree.children;
      renderNodes(nodesToRender, treeBox, isFilterActive);
      if (treeBox.childNodes.length === 0) {
        treeBox.innerHTML = '<div style="color:var(--muted);font-size:12px;padding:6px">Совпадений нет (будет создана новая папка при подтверждении)</div>';
      }
    }

    pathInput.addEventListener('input', () => {
      const clean = pathInput.value.trim().replace(/^\/+|\/+$/g, '');
      isFiltering = clean.length > 2;
      filterOverrides.clear();
      onPathChange?.(clean);
      renderTree();
    });

    clearBtn.onclick = () => {
      pathInput.value = '';
      isFiltering = false;
      filterOverrides.clear();
      onPathChange?.('');
      renderTree();
      pathInput.focus();
    };

    refreshBtn.onclick = async () => {
      treeBox.innerHTML = '<div style="color:var(--muted);font-size:12px;padding:6px">Сканирование...</div>';
      try {
        rootTree = await loadTree(rootPath, true);
        renderTree();
      } catch (err) {
        treeBox.innerHTML = `<div style="color:#ff7b72;font-size:12px;padding:6px">Ошибка: ${err.message}</div>`;
      }
    };

    loadTree(rootPath, false)
      .then((t) => {
        rootTree = t;
        renderTree();
      })
      .catch((err) => {
        treeBox.innerHTML = `<div style="color:#ff7b72;font-size:12px;padding:6px">Ошибка: ${err.message}</div>`;
      });

    return {
      el: wrap,
      getPath: () => pathInput.value.trim().replace(/^\/+|\/+$/g, ''),
      setPath: (p) => {
        isFiltering = false;
        filterOverrides.clear();
        pathInput.value = p;
        onPathChange?.(p);
        renderTree();
      }
    };
  }

  api.dirTree = { loadTree, addPathToCache, removePathFromCache, createWidget };
}
