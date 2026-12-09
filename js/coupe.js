/* Découpe d'un bâtiment par un trait tracé par l'utilisateur. */
const COUPE = (() => {
  const M = MESURE;

  /* Type du mur d'origine sur lequel se trouve le segment p-q, ou 'coupe' s'il est nouveau. */
  function typeParent(p, q, bat) {
    const u = M.unit(M.sub(q, p));
    for (const an of bat.anneaux) {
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
    return 'coupe';
  }

  function anneau(ring, trou, bat) {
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
    const types = s.map((p, i) => typeParent(p, s[(i + 1) % s.length], bat));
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

  return { couper };
})();
