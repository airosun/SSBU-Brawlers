// Class symbols: the images in /images/icons (Zoner.png, Heavy.png, Brawler.png,
// Grappler.png, Rushdown.png, Swordie.png). They're black silhouettes, shown in
// white in the game (the .cicon style inverts them) so they stand out on the class colors.
window.CLASS_ICON_URL = cls => `/images/icons/${cls}.png`;
window.classIcon = (cls, size = 14) =>
  `<img class="cicon" src="${window.CLASS_ICON_URL(cls)}" width="${size}" height="${size}" alt="" aria-hidden="true" onerror="this.remove()">`;
