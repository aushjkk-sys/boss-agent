// All icon geometry is local. Only predefined paths are inserted into markup.
const shapes = {
  star: '<path d="m12 2 3.1 6.4 7 1-5.1 5 1.2 7L12 18l-6.2 3.4 1.2-7-5.1-5 7-1Z" fill="#ffcf64"/>',
  followups: '<path d="M14 20H4a2 2 0 0 1-2-2v-1a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2"/><circle cx="8.5" cy="6" r="3.5"/><path d="M15 4h5a2 2 0 0 1 2 2v6l-3-2h-3"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="M6 4l13 8-13 8z"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  sequence: '<rect x="3" y="3" width="14" height="8" rx="2"/><path d="M7 7h6m-6 7v3a2 2 0 0 0 2 2h8l4 3V11a2 2 0 0 0-1-1M11 15h6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  message: '<path d="M20 15a4 4 0 0 1-4 4H9l-6 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8Z"/><path d="M7 9h10M7 13h6"/>',
  shuffle: '<path d="M3 6h2c5 0 8 12 13 12h3m-4-4 4 4-4 4M3 18h2c2 0 3-2 4.5-4M14 9c1.5-2 2.5-3 4-3h3m-4-4 4 4-4 4"/>',
  spark: '<path d="M10 4c.8 6 2.5 7.5 8 8-5.5.8-7.2 2.4-8 9-.8-6.6-2.5-8.2-8-9 5.5-.5 7.2-2 8-8Zm9-3v6m-3-3h6m-3 13v5m-2.5-2.5h5"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/>',
  shield: '<path d="M12 2c3 2 6 3 9 3v6c0 5-4 9-9 11-5-2-9-6-9-11V5c3 0 6-1 9-3Z"/><path d="m8 12 3 3 5-6"/>',
  search: '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>',
  bookmark: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.7L5 21V4a1 1 0 0 1 1-1Z"/>',
  send: '<path d="m3 10 18-7-7 18-3.4-7.6L3 10Zm7.6 3.4L21 3"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  book: '<path d="M12 6c-3-2-6-2.5-10-1v14c4-1.5 7-1 10 1 3-2 6-2.5 10-1V5c-4-1.5-7-1-10 1Zm0 0v14"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9ZM14 3v6h6M8 13h8m-8 4h6"/>',
  tune: '<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.3"/><circle cx="15" cy="17" r="2.3"/>',
  history: '<path d="M3.5 10A8.7 8.7 0 1 1 5 17m-2-7h5m-5 0V5m9 2v5l3.5 2"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>',
  refresh: '<path d="M20.5 9A8.7 8.7 0 0 0 5.3 6.5L3 10m0-5v5h5m-4.5 5A8.7 8.7 0 0 0 19 17.5l2-3.5m0 5v-5h-5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 2.8c-1 .4-1 1.1-1 1.8m0 3.1v.1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.2"/>',
  monitor: '<rect x="2.5" y="4" width="19" height="13" rx="2.4"/><path d="M12 17v3m-4 0h8"/>',
  save: '<path d="M4 3h13l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 1-2Zm3 0v6h9V3M7 21v-8h10v8"/>',
  briefcase: '<rect x="3" y="7" width="18" height="14" rx="2.5"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 11c6 3 12 3 18 0m-9 1v3"/>',
  pin: '<path d="M19.5 10c0 5.5-7.5 11.5-7.5 11.5S4.5 15.5 4.5 10a7.5 7.5 0 1 1 15 0Z"/><circle cx="12" cy="10" r="2.6"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sort: '<path d="M4 6h16M4 12h11M4 18h6"/>',
  export: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  upload: '<path d="M12 15V3M7 8l5-5 5 5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  layers: '<path d="m3 7 9-4.5L21 7l-9 4.5L3 7Zm0 5 9 4.5 9-4.5M3 17l9 4.5 9-4.5"/>',
  bolt: '<path d="m13 2-9 12h7l-1 8 10-13h-8Z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a7 6 0 0 1 7-6h2a7 6 0 0 1 7 6v1"/>',
  link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.3"/><rect x="14" y="3" width="7" height="7" rx="1.3"/><rect x="3" y="14" width="7" height="7" rx="1.3"/><rect x="14" y="14" width="7" height="7" rx="1.3"/>',
  list: '<path d="M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5"/>',
};
export function icon(name, size = 18) {
  return '<svg aria-hidden="true" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (shapes[name] || '') + '</svg>';
}

export function hydrate(root = document) {
  root.querySelectorAll('[data-icon]').forEach(node => {
    node.innerHTML = icon(node.dataset.icon, Number(node.dataset.size) || 18);
  });
}
