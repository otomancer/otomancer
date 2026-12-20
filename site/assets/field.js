// B: a seeded flow field. Same seed, same picture; "new pattern" draws another. Static under prefers-reduced-motion.
(function () {
  var c = document.getElementById('field'), ctx = c.getContext('2d'), seedv = document.getElementById('seedv');
  var seed, rnd, parts, raf, reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function field(x, y, t) { return Math.sin(x * f1 + t) + Math.cos(y * f2 - t * .7) + Math.sin((x + y) * f3); }
  var f1, f2, f3, hue;
  function start(s) {
    cancelAnimationFrame(raf); seed = s; rnd = mulberry(s); seedv.textContent = 'seed ' + s;
    c.width = innerWidth; c.height = innerHeight; ctx.fillStyle = '#08090c'; ctx.fillRect(0, 0, c.width, c.height);
    f1 = .002 + rnd() * .004; f2 = .002 + rnd() * .004; f3 = .001 + rnd() * .003; hue = rnd() * 360;
    parts = []; for (var i = 0; i < 700; i++) parts.push({ x: rnd() * c.width, y: rnd() * c.height, h: hue + rnd() * 70 });
    var frames = 0;
    (function step() {
      ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = 'rgba(8,9,12,.035)'; ctx.fillRect(0, 0, c.width, c.height); ctx.globalCompositeOperation = 'lighter'; ctx.lineWidth = 1.3;
      parts.forEach(function (p) {
        var a = field(p.x, p.y, frames * .002) * 1.6; ctx.strokeStyle = 'hsla(' + p.h + ',95%,66%,.75)'; ctx.beginPath(); ctx.moveTo(p.x, p.y);
        p.x += Math.cos(a) * 1.4; p.y += Math.sin(a) * 1.4; ctx.lineTo(p.x, p.y); ctx.stroke();
        if (p.x < 0 || p.y < 0 || p.x > c.width || p.y > c.height) { p.x = rnd() * c.width; p.y = rnd() * c.height; }
      });
      frames++; if (reduce && frames > 400) return; raf = requestAnimationFrame(step);
    })();
  }
  var reseed = document.getElementById('reseed'); reseed.hidden = false; reseed.onclick = function () { start(Math.floor(Math.random() * 99999)); };
  addEventListener('resize', function () { start(seed); });
  start(Number(new URLSearchParams(location.search).get('seed')) || 2026);
})();
