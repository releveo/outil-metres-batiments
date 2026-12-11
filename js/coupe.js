/* Découpe d'un bâtiment par un trait tracé par l'utilisateur. */
const COUPE = (() => {
  const M = MESURE;

  /* Type du mur d'origine sur lequel se trouve le segment p-q, ou 'coupe' s'il est nouveau. */
  function typeParent(p, q, bat, defaut = 'coupe') {
    const u = M.unit(M.sub(q, p));
    for (const an of (Array.isArray(bat) ? bat.flatMap(b => b.anneaux) : bat.anneaux)) {
      const s = an.sommets, N = s.length;
      for (let i = 0; i < N; i++) {
        const a = s[i], b = s[(i + 1) % N];
        const v = M.unit(M.sub(b, a)), n = [v[1], -v[0]];
        if (Math.abs(u[0] * v[1] - u[1] * v[0]) > 0.01) continue;
        if (Math.abs(M.dot(n, M.sub(p, a))) >= 0.02 || Math.abs(M.dot(n, M.sub(q, a))) >= 0.02) continue;
        // le milieu du nouveau bord doit tomber sur ce mur (murs alignés : mitoyen puis façade…)
        const t = M.dot(M.sub(M.mul(M.add(p, q), 0.5), a), v);
        if (t >= -0.02 && t <= M.len(M.sub(b, a)) + 0.02) return an.types[i];
      }
    }
    if (defaut === 'facade') { // réunion : sommets légèrement recollés, on prend le mur d'origine le plus proche
      const mil = M.mul(M.add(p, q), 0.5);
      let best = null;
      for (const an of bat.flatMap(b => b.anneaux)) an.sommets.forEach((a, i) => {
        const b = an.sommets[(i + 1) % an.sommets.length], v = M.unit(M.sub(b, a));
        if (Math.abs(u[0] * v[1] - u[1] * v[0]) > 0.05) return;
        const d = M.distSegment(mil, a, b);
        if (d < 0.25 && (!best || d < best.d)) best = { d, t: an.types[i] };
      });
      if (best) return best.t;
    }
    return defaut;
  }

  function anneau(ring, trou, bat, defaut) {
    let s = M.orienter(M.nettoyer(ring), trou);
    // supprime les points alignés créés par la découpe sur un même mur
    let change = true;
    while (change && s.length > 3) {
      change = false;
      for (let i = 0; i < s.length; i++) {
        const a = s[(i - 1 + s.length) % s.length], b = s[i], c = s[(i + 1) % s.length];
        const u = M.unit(M.sub(b, a)), v = M.unit(M.sub(c, b));
        if (Math.abs(u[0] * v[1] - u[1] * v[0]) < 1e-4 && M.dot(u, v) > 0) { s.splice(i, 1); change = true; break; }
      }
    }
    const types = s.map((p, i) => typeParent(p, s[(i + 1) % s.length], bat, defaut));
    return { trou, sommets: s, types };
  }

  /* Renvoie la liste des morceaux (chacun = liste d'anneaux), ou null. */
  function couper(bat, p1, p2) {
    const d = M.unit(M.sub(p2, p1));
    const m = [-d[1], d[0]];
    const G = 5000;
    const a = M.sub(p1, M.mul(d, G)), b = M.add(p2, M.mul(d, G));
    const cote = k => [[a, b, M.add(b, M.mul(m, G * k)), M.add(a, M.mul(m, G * k)), a]];
    const poly = bat.anneaux.map(an => an.sommets.concat([an.sommets[0]]));
    const morceaux = [];
    for (const k of [1, -1]) {
      for (const p of polygonClipping.intersection([poly], cote(k))) {
        const anneaux = p.map((ring, i) => anneau(ring.slice(0, -1), i > 0, bat)).filter(an => an.sommets.length >= 3);
        if (anneaux.length && Math.abs(M.aireSignee(anneaux[0].sommets)) > 1) morceaux.push(anneaux);
      }
    }
    return morceaux.length >= 2 ? morceaux : null;
  }

  /* Le segment tracé p1-p2 touche-t-il le contour (ou passe-t-il dedans) ? */
  function traverse(bat, p1, p2) {
    const croise = (a, b, c, d) => {
      const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
      return o(a, b, c) * o(a, b, d) <= 0 && o(c, d, a) * o(c, d, b) <= 0;
    };
    const ann = bat.anneaux.map(an => an.sommets);
    if (M.dansPolygone(p1, ann) || M.dansPolygone(p2, ann)) return true;
    return ann.some(s => s.some((a, i) => croise(p1, p2, a, s[(i + 1) % s.length])));
  }

  /* Réunit plusieurs bâtiments qui se touchent en un seul contour (anneaux), ou null s'ils sont séparés. */
  function fusionner(bats) {
    // recolle les petits écarts du cadastre (quelques cm) : un sommet très proche d'un mur voisin est posé dessus
    const TOL = 0.15;
    const copies = bats.map(b => b.anneaux.map(an => an.sommets.map(p => p.slice())));
    copies.forEach((anns, i) => anns.forEach(s => s.forEach((p, k) => {
      let best = null;
      copies.forEach((autres, j) => { if (j === i) return; autres.forEach(t => t.forEach((a, m) => {
        const b = t[(m + 1) % t.length];
        const d = M.distSegment(p, a, b);
        if (d > 1e-6 && d < TOL && (!best || d < best.d)) {
          const v = M.sub(b, a), L2 = M.dot(v, v), u = Math.max(0, Math.min(1, M.dot(M.sub(p, a), v) / L2));
          best = { d, q: M.add(a, M.mul(v, u)) };
        }
      })); });
      if (best) s[k] = best.q;
    })));
    const polys = copies.map(anns => anns.map(s => s.concat([s[0]])));
    let res = polygonClipping.union(...polys.map(p => [p]));
    // on écarte les miettes (fentes de quelques cm entre deux contours)
    res = res.map(p => p.filter((ring, i) => i === 0 || Math.abs(M.aireSignee(ring.slice(0, -1))) > 0.5))
      .filter(p => Math.abs(M.aireSignee(p[0].slice(0, -1))) > 1);
    if (res.length !== 1) return null;
    return res[0].map((ring, i) => anneau(ring.slice(0, -1), i > 0, bats, 'facade')).filter(an => an.sommets.length >= 3);
  }

  return { couper, traverse, fusionner };
})();
