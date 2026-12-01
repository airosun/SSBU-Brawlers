// Class symbols, drawn on a 24x24 grid in the current text color.
// Used on the class wheel, fighter bases and class labels.
window.CLASS_ICONS = {
  // Zoner: a gun
  Zoner: '<path d="M1.5 7h17.5l1-1.5h2.5V11H19l-.8 1H12.8l-2.4 7.5H5.3l2.3-7.5H1.5z"/><path d="M12.6 12h3.1l-1 2.6c-.3.7-.9 1-1.6 1h-1.4z" fill-opacity=".9"/><path d="M3 8.6h13v1.2H3z" fill="#000" fill-opacity=".3"/>',
  // Heavy: a heavy weight with a handle
  Heavy: '<path d="M8.5 6.5a3.5 3.5 0 0 1 7 0h-2a1.5 1.5 0 0 0-3 0z"/><path d="M7 8h10l3.5 12.5h-17z"/><path d="M9.2 13.2h1.4v1.7l1.6-1.7h1.8l-2 2.1 2.1 2.6h-1.8l-1.7-2.1v2.1H9.2z" fill="#000" fill-opacity=".35"/>',
  // Brawler: a boxing glove
  Brawler: '<rect x="5.5" y="2.5" width="14" height="13" rx="5.5"/><ellipse cx="5" cy="11" rx="2.6" ry="3.4"/><path d="M7.2 12.3c1.6-1.2 3.6-1.5 5.3-.8" fill="none" stroke="#000" stroke-opacity=".35" stroke-width="1.4" stroke-linecap="round"/><rect x="7" y="16.5" width="11" height="5.5" rx="1.2"/><path d="M8.5 18.5h8" stroke="#000" stroke-opacity=".35" stroke-width="1.2"/>',
  // Grappler: an open hand
  Grappler: '<rect x="5.6" y="5" width="2.6" height="9" rx="1.3" transform="rotate(-14 6.9 9.5)"/><rect x="9" y="2" width="2.6" height="11" rx="1.3"/><rect x="12.4" y="2.6" width="2.6" height="10.5" rx="1.3"/><rect x="15.8" y="5" width="2.6" height="9" rx="1.3" transform="rotate(12 17.1 9.5)"/><path d="M6.5 12.5h12.5v3.8c0 3.3-2.6 5.7-6.1 5.7-3.4 0-6.4-2.4-6.4-5.7z"/><rect x="3.4" y="10.6" width="2.8" height="7.6" rx="1.4" transform="rotate(-42 4.8 14.4)"/>',
  // Rushdown: a shoe with speed lines behind it
  Rushdown: '<path d="M9.5 8.5h4l1.2 3.2c2.3.4 4.6 1.2 6.4 2.6.8.6 1.1 1.5 1.1 2.4V18H9.2z"/><path d="M9 18.8h13.2v1.7H9z"/><path d="M1.5 9.5h6v1.6h-6zM.5 13h6.6v1.6H.5zM2 16.5h5.4v1.6H2z"/><path d="M12.3 12.2l1.2-.4.4 1.2-1.2.4zM14 14l1.2-.4.4 1.2-1.2.4z" fill="#000" fill-opacity=".35"/>',
  // Swordie: a sword
  Swordie: '<path d="M20.8 2.2l-.7 4.6-9.3 9.3-2.9-2.9 9.3-9.3z"/><path d="M5.3 12.6l1.4-1.4 6.1 6.1-1.4 1.4z"/><path d="M8.8 16.6l1.5 1.5-4.2 4.2-1.5-1.5z"/><circle cx="4" cy="20" r="1.9"/>',
};
window.classIcon = (cls, size = 14) =>
  window.CLASS_ICONS[cls]
    ? `<svg class="cicon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor" aria-hidden="true">${window.CLASS_ICONS[cls]}</svg>`
    : '';
