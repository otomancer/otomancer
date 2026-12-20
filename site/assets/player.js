// One clip at a time: starting a player pauses the others. The page works without this file.
document.addEventListener('play', (e) => {
  for (const a of document.querySelectorAll('audio')) if (a !== e.target) a.pause();
}, true);
