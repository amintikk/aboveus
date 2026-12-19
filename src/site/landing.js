import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/fraunces/opsz-italic.css';
import './site.css';

// Quiet starfield that drifts slowly around the celestial pole.
const c = document.getElementById('stars');
if (c) {
  const g = c.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W, H, dpr, stars;
  const seed = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  const make = () => Array.from({ length: Math.round(W * H / 2600) }, () => ({
    a: seed() * Math.PI * 2, r: Math.sqrt(seed()) * Math.hypot(W, H) * 0.75, m: seed() ** 3, tw: seed() * 6,
  }));
  const size = () => {
    dpr = Math.min(devicePixelRatio || 1, 2); W = innerWidth; H = innerHeight;
    c.width = W * dpr; c.height = H * dpr; stars = make();
  };
  size(); addEventListener('resize', size);
  const draw = t => {
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const rot = reduce ? 0 : t * 0.0000045, cx = W * 0.82, cy = -H * 0.1;
    for (const s of stars) {
      const a = s.a + rot, x = cx + Math.cos(a) * s.r, y = cy + Math.sin(a) * s.r;
      if (x < -2 || x > W + 2 || y < -2 || y > H + 2) continue;
      const tw = reduce ? 1 : 0.75 + 0.25 * Math.sin(t * 0.0012 + s.tw);
      g.globalAlpha = (0.25 + s.m * 0.75) * tw;
      g.fillStyle = s.m > 0.6 ? '#fff4dc' : '#dfe6ff';
      g.beginPath(); g.arc(x, y, 0.4 + s.m * 1.3, 0, 6.283); g.fill();
    }
    if (!reduce) requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}
