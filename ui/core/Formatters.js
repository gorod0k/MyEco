const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

export function formatSize(bytes, isDir = false) {
  if (isDir) return 'Папка';
  if (bytes == null || bytes < 0) return '—';
  const KB = 1024;
  const MB = 1024 * 1024;
  const GB = 1024 * 1024 * 1024;
  if (bytes >= GB) return (bytes / GB).toFixed(1) + ' ГБ';
  if (bytes >= MB) return (bytes / MB).toFixed(1) + ' МБ';
  if (bytes >= KB) return Math.round(bytes / KB) + ' КБ';
  return bytes + ' Б';
}

export function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${String(d.getFullYear()).slice(-2)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function naturalCompare(a, b) {
  return collator.compare(a, b);
}

export function getExt(filename) {
  const idx = filename.lastIndexOf('.');
  return idx > 0 ? filename.slice(idx + 1).toLowerCase() : '';
}
