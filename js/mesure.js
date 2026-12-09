/* Calcul des façades : recalage de chaque mur sur le LiDAR HD, longueurs,
   incertitudes, orientations, mitoyens. Coordonnées en Lambert 93 (mètres). */
const MESURE = (() => {
  const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const mul = (a, k) => [a[0] * k, a[1] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const len = a => Math.hypot(a[0], a[1]);
  const unit = a => { const l = len(a); return [a[0] / l, a[1] / l]; };
  const mediane = t => {
    const s = t.filter(v => !Number.isNaN(v)).sort((a, b) => a - b);
    if (!s.length) return NaN;
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  /* ---------- Réglages ---------- */
  const PAS_PROFIL = 0.25;   // un profil tous les 25 cm le long du mur
  const DEMI_PROFIL = 4.0;   // on cherche le bord jusqu'à 4 m de part et d'autre
  const PAS_ECH = 0.1;       // échantillonnage le long d'un profil
  const MARCHE_MIN = 1.5;    // un mur = au moins 1,5 m de différence de hauteur
  const SOL = 1.5;           // en dessous : sol, rue, cour
  const SEUIL_MITOYEN = 1.0; // un voisin IGN à moins de 1 m = bâtiment collé
  const REG = { nettete: 0, mitoyen: 1.2, distMitoyen: SEUIL_MITOYEN };

  /* ---------- Anneaux ---------- */
  function aireSignee(r) {
    let s = 0;
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s / 2;
  }

  function nettoyer(r) {
    const out = [];
    for (const p of r) {
      const q = [p[0], p[1]];
      if (!out.length || len(sub(q, out[out.length - 1])) > 0.01) out.push(q);
    }
    while (out.length > 1 && len(sub(out[0], out[out.length - 1])) <= 0.01) out.pop();
    return out;
  }

  function distSegment(p, a, b) {
    const ab = sub(b, a), l2 = dot(ab, ab);
    let t = l2 ? dot(sub(p, a), ab) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return len(sub(p, add(a, mul(ab, t))));
  }

  function douglasChaine(pts, tol) {
    if (pts.length < 3) return pts;
    let dmax = 0, k = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = distSegment(pts[i], pts[0], pts[pts.length - 1]);
      if (d > dmax) { dmax = d; k = i; }
    }
    if (dmax <= tol) return [pts[0], pts[pts.length - 1]];
    const g = douglasChaine(pts.slice(0, k + 1), tol);
    const d = douglasChaine(pts.slice(k), tol);
    return g.slice(0, -1).concat(d);
  }

  /* Simplifie un anneau fermé (supprime les micro-décrochements du dessin IGN). */
  function simplifier(r, tol) {
    if (r.length < 4) return r;
    let k = 0, dmax = 0;
    for (let i = 1; i < r.length; i++) {
      const d = len(sub(r[i], r[0]));
      if (d > dmax) { dmax = d; k = i; }
    }
    const c1 = douglasChaine(r.slice(0, k + 1), tol);
    const c2 = douglasChaine(r.slice(k).concat([r[0]]), tol);
    const res = c1.slice(0, -1).concat(c2.slice(0, -1));
    return res.length >= 3 ? res : r;
  }

  /* Extérieur dans le sens trigonométrique, cours dans le sens horaire :
     ainsi la normale (u.y, -u.x) pointe toujours hors de la matière. */
  function orienter(r, trou) {
    const a = aireSignee(r);
    if ((!trou && a < 0) || (trou && a > 0)) return r.slice().reverse();
    return r;
  }

  function dansAnneau(p, r) {
    let dedans = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i], b = r[j];
      if ((a[1] > p[1]) !== (b[1] > p[1]) &&
          p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) dedans = !dedans;
    }
    return dedans;
  }

  function dansPolygone(p, anneaux) {
    if (!dansAnneau(p, anneaux[0])) return false;
    for (let i = 1; i < anneaux.length; i++) if (dansAnneau(p, anneaux[i])) return false;
    return true;
  }

  /* ---------- Lecture de la grille LiDAR ---------- */
  function hauteurEn(g, x, y) {
    const fx = (x - g.x1) / g.res - 0.5, fy = (g.y2 - y) / g.res - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy);
    if (i < 0 || j < 0 || i + 1 >= g.w || j + 1 >= g.h) return NaN;
    const tx = fx - i, ty = fy - j, d = g.data, w = g.w;
    const v00 = d[j * w + i], v10 = d[j * w + i + 1], v01 = d[(j + 1) * w + i], v11 = d[(j + 1) * w + i + 1];
    return (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
  }

  function partDonnees(g) {
    let n = 0;
    for (let k = 0; k < g.data.length; k++) if (!Number.isNaN(g.data[k])) n++;
    return n / g.data.length;
  }

  /* Analyse d'un profil perpendiculaire au mur : position du bord (s, en m, positif vers
     l'extérieur), hauteurs intérieure et extérieure. */
  function analyserProfil(h, mini) {
    const N = h.length, c = (N - 1) / 2;
    let meilleur = null;
    const marches = new Array(N).fill(NaN);
    const ech = []; // (hin, hout) par position
    for (let k = 10; k < N - 10; k++) {
      const hin = mediane(h.slice(k - 10, k - 1));
      const hout = mediane(h.slice(k + 2, k + 11));
      ech[k] = [hin, hout];
      marches[k] = hin - hout;
    }
    for (let k = 11; k < N - 11; k++) {
      const m = marches[k];
      if (Number.isNaN(m) || Math.abs(m) < mini) continue;
      if (Math.abs(m) < Math.abs(marches[k - 1]) || Math.abs(m) < Math.abs(marches[k + 1])) continue;
      if (REG.nettete) {
        // un mur est une marche franche : la différence doit déjà exister à ±0,3-0,5 m
        const net = mediane(h.slice(k - 5, k - 2)) - mediane(h.slice(k + 3, k + 6));
        if (Number.isNaN(net) || Math.sign(net) !== Math.sign(m) || Math.abs(net) < REG.nettete * Math.abs(m)) continue;
      }
      const s = (k - c) * PAS_ECH;
      const score = Math.abs(m) - 0.8 * Math.abs(s);
      if (!meilleur || score > meilleur.score) meilleur = { k, s, score, m };
    }
    if (!meilleur) return null;
    const [hin, hout] = ech[meilleur.k];
    const k = meilleur.k, haut = meilleur.m > 0 ? -1 : 1; // côté haut : intérieur (-1) ou extérieur (+1)
    // Niveaux de part et d'autre, pris un peu plus loin pour ne pas être faussés par une pente
    // (balcons, débords) : côté haut entre 0,6 et 2 m du bord, côté bas entre 0,6 et 1,5 m.
    const fenetre = (sens, d1, d2) => {
      const a = k + sens * d1, b = k + sens * d2;
      return mediane(h.slice(Math.max(0, Math.min(a, b)), Math.min(N, Math.max(a, b) + 1)));
    };
    const nHaut = fenetre(haut, 6, 20), nBas = fenetre(-haut, 6, 15);
    if (Number.isNaN(nHaut) || Number.isNaN(nBas) || nHaut - nBas < mini) return null;
    const croisement = niveau => {
      let best = null;
      for (let j = Math.max(0, k - 20); j < Math.min(N - 1, k + 20); j++) {
        const a = h[j] - niveau, b = h[j + 1] - niveau;
        if (Number.isNaN(a) || Number.isNaN(b) || a * b > 0 || a === b) continue;
        const s = (j - c + a / (a - b)) * PAS_ECH;
        if (!best || Math.abs(j - k) < Math.abs(best.j - k)) best = { j, s };
      }
      return best;
    };
    // Le mur est en HAUT de la chute de hauteur (90 %) : un balcon ou un débord forme une pente
    // qui commence au mur ; le milieu de la pente serait trop à l'extérieur.
    const s90 = croisement(nBas + 0.9 * (nHaut - nBas));
    const s10 = croisement(nBas + 0.1 * (nHaut - nBas));
    if (!s90) return null;
    return {
      s: s90.s, hin, hout, signe: Math.sign(meilleur.m),
      rampe: s10 ? Math.abs(s10.s - s90.s) : NaN
    };
  }

  /* Ajustement robuste d'une droite d = a + b t sur les bords trouvés. */
  function ajuster(pts) {
    let garde = pts.slice(), a = 0, b = 0, res = [];
    for (let it = 0; it < 4; it++) {
      const n = garde.length;
      if (n < 3) return null;
      let st = 0, sd = 0, stt = 0, std = 0;
      for (const p of garde) { st += p.t; sd += p.d; stt += p.t * p.t; std += p.t * p.d; }
      const den = n * stt - st * st;
      b = den ? (n * std - st * sd) / den : 0;
      a = (sd - b * st) / n;
      res = pts.map(p => p.d - (a + b * p.t));
      const mad = mediane(garde.map(p => Math.abs(p.d - (a + b * p.t))));
      const lim = Math.max(0.12, 3 * 1.4826 * mad);
      garde = pts.filter((p, i) => Math.abs(res[i]) <= lim);
    }
    const n = garde.length;
    const r2 = garde.reduce((s, p) => s + (p.d - (a + b * p.t)) ** 2, 0);
    const ecart = Math.sqrt(r2 / Math.max(1, n - 2));
    return { a, b, n, ecart };
  }

  function prochesVoisins(a, b, voisins) {
    let n = 0;
    for (const f of [0.15, 0.5, 0.85]) {
      const p = add(a, mul(sub(b, a), f));
      let dmin = Infinity;
      for (const r of voisins) {
        for (let i = 0; i < r.length; i++) {
          const d = distSegment(p, r[i], r[(i + 1) % r.length]);
          if (d < dmin) dmin = d;
        }
      }
      if (dmin < REG.distMitoyen) n++;
    }
    return n >= 2;
  }

  /* Recale chaque mur d'un anneau sur le LiDAR. Renvoie une liste de "lignes". */
  function affinerAnneau(anneau, trou, grille, voisins, precisionIGN, fusion = true) {
    const lignes = [];
    const N = anneau.length;
    for (let i = 0; i < N; i++) {
      const a = anneau[i], b = anneau[(i + 1) % N];
      const L = len(sub(b, a));
      const u = unit(sub(b, a));
      const n = [u[1], -u[0]];
      const base = {
        a, u, n, c: dot(n, a), sigma: precisionIGN, mesure: false,
        type: trou ? 'cour' : 'facade', profils: 0, valides: 0, hautExt: NaN, hautInt: NaN
      };
      const voisin = prochesVoisins(a, b, voisins);
      if (voisin) base.type = 'mitoyen';

      const trouves = [];
      const sansBord = [];
      if (grille && L >= 1.2) {
        const marge = Math.min(0.6, L / 4);
        for (let t = marge; t <= L - marge + 1e-9; t += PAS_PROFIL) {
          const p0 = add(a, mul(u, t));
          const h = [];
          for (let s = -DEMI_PROFIL; s <= DEMI_PROFIL + 1e-9; s += PAS_ECH) {
            const q = add(p0, mul(n, s));
            h.push(hauteurEn(grille, q[0], q[1]));
          }
          base.profils++;
          const r = analyserProfil(h, voisin ? REG.mitoyen : MARCHE_MIN);
          if (r) trouves.push({ t, d: r.s, hin: r.hin, hout: r.hout, signe: r.signe, rampe: r.rampe });
          else sansBord.push(mediane(h.slice(0, 31)), mediane(h.slice(-31)));
        }
      }

      // Groupe dominant : matière plus haute à l'intérieur (cas normal) ou voisin plus haut.
      const pos = trouves.filter(p => p.signe > 0), neg = trouves.filter(p => p.signe < 0);
      const groupe = pos.length >= neg.length ? pos : neg;
      if (groupe.length >= Math.max(4, 0.4 * base.profils)) {
        const f = ajuster(groupe);
        if (f && f.n >= Math.max(4, 0.35 * base.profils) && Math.abs(f.b) < 0.45) {
          const uN = unit(add(u, mul(n, f.b)));
          const nN = [uN[1], -uN[0]];
          const tm = L / 2;
          const p0 = add(add(a, mul(u, tm)), mul(n, f.a + f.b * tm));
          const indep = Math.max(1, f.n * PAS_PROFIL / 0.5);
          // incertitude de position du mur (1 écart-type), y compris l'inclinaison
          const sigma = Math.sqrt((f.ecart * f.ecart / indep) * 4 + 0.03 * 0.03);
          Object.assign(base, {
            u: uN, n: nN, c: dot(nN, p0), sigma, mesure: true, valides: f.n,
            hautExt: mediane(groupe.map(p => p.hout)), hautInt: mediane(groupe.map(p => p.hin)),
            rampe: mediane(groupe.map(p => p.rampe)),
            a: add(a, mul(n, f.a))
          });
          if (!voisin && base.hautExt >= SOL && base.type !== 'cour') base.devant = true;
        }
      }
      if (!base.mesure) {
        base.valides = groupe.length;
        const hautDesDeuxCotes = sansBord.length && mediane(sansBord) >= SOL;
        if (!voisin) base.type = hautDesDeuxCotes ? 'inconnu' : base.type;
      }
      base.L = L;
      lignes.push(base);
    }
    return fusion ? fusionner(lignes) : lignes;
  }

  /* Deux murs mesurés quasiment alignés (même plan de façade) ne forment qu'un seul mur :
     on les fusionne, ainsi que le micro-décrochement du dessin IGN qui les sépare. */
  const surLigne = l => sub(l.a, mul(l.n, dot(l.n, l.a) - l.c));
  function memePlan(A, C) {
    if (!A.mesure || !C.mesure || A.type !== C.type || dot(A.n, C.n) < 0.985) return false;
    return Math.abs(dot(A.n, surLigne(C)) - A.c) < 0.35 && Math.abs(dot(C.n, surLigne(A)) - C.c) < 0.35;
  }
  function fusion(A, C, B) {
    const wA = A.L, wC = C.L;
    const n = unit(add(mul(A.n, wA), mul(C.n, wC)));
    const cA = dot(n, surLigne(A)), cC = dot(n, surLigne(C));
    const c = (wA * cA + wC * cC) / (wA + wC);
    const sig = Math.sqrt(wA * wA * A.sigma * A.sigma + wC * wC * C.sigma * C.sigma) / (wA + wC) +
      Math.abs(cA - cC) / 2;
    return Object.assign({}, A, {
      n, u: [-n[1], n[0]], c, sigma: sig, L: wA + wC + (B ? B.L : 0),
      profils: A.profils + C.profils + (B ? B.profils : 0), valides: A.valides + C.valides,
      devant: A.devant || C.devant
    });
  }
  function fusionner(lignes) {
    let change = true;
    while (change && lignes.length > 3) {
      change = false;
      const N = lignes.length;
      for (let i = 0; i < N && !change; i++) {
        const A = lignes[i], B = lignes[(i + 1) % N], C = lignes[(i + 2) % N];
        if (memePlan(A, B)) {
          lignes = lignes.map((l, k) => k === i ? fusion(A, B) : l).filter((l, k) => k !== (i + 1) % N);
          change = true;
        } else if (N > 4 && !B.mesure && B.L < 1.5 && memePlan(A, C)) {
          const ib = (i + 1) % N, ic = (i + 2) % N;
          lignes = lignes.map((l, k) => k === i ? fusion(A, C, B) : l).filter((l, k) => k !== ib && k !== ic);
          change = true;
        }
      }
    }
    return lignes;
  }

  /* ---------- Sommets, longueurs, incertitudes ---------- */
  const SIN_MIN = Math.sin(15 * Math.PI / 180);

  function ligneDecalee(l, debord) {
    if (debord && l.mesure && (l.type === 'facade' || l.type === 'cour') && !l.devant) {
      return Object.assign({}, l, { c: l.c - debord });
    }
    return l;
  }

  function intersection(A, B) {
    const det = A.n[0] * B.n[1] - A.n[1] * B.n[0];
    if (Math.abs(det) < SIN_MIN) {
      // murs presque alignés : on garde le point de jonction d'origine projeté sur les deux
      const pA = sub(B.a, mul(A.n, dot(A.n, B.a) - A.c));
      const pB = sub(B.a, mul(B.n, dot(B.n, B.a) - B.c));
      return { p: mul(add(pA, pB), 0.5), sin: SIN_MIN, cos: 1 };
    }
    const x = (A.c * B.n[1] - A.n[1] * B.c) / det;
    const y = (A.n[0] * B.c - A.c * B.n[0]) / det;
    return { p: [x, y], sin: Math.abs(det), cos: Math.abs(dot(A.n, B.n)) };
  }

  /* Calcule sommets et murs d'un anneau à partir de ses lignes. */
  function calculerAnneau(lignesBrutes, debord) {
    const L = lignesBrutes.map(l => ligneDecalee(l, debord));
    const N = L.length;
    const inter = [];
    for (let i = 0; i < N; i++) inter.push(intersection(L[(i - 1 + N) % N], L[i]));
    const sommets = inter.map(x => x.p);
    const murs = [];
    for (let i = 0; i < N; i++) {
      const s = inter[i], e = inter[(i + 1) % N];
      const prev = L[(i - 1 + N) % N], next = L[(i + 1) % N], self = L[i];
      const longueur = len(sub(sommets[(i + 1) % N], sommets[i]));
      const cot1 = s.cos / s.sin, cot2 = e.cos / e.sin;
      const var_ = (prev.sigma / s.sin) ** 2 + (next.sigma / e.sin) ** 2 +
        (self.sigma * (cot1 + cot2)) ** 2 + 0.05 ** 2;
      const incertitude = 2 * Math.sqrt(var_); // ~95 %
      const milieu = mul(add(sommets[i], sommets[(i + 1) % N]), 0.5);
      murs.push({ index: i, longueur, incertitude, milieu, n: self.n, ligne: self });
    }
    return { sommets, murs };
  }

  /* Contrôle de chaque mur dessiné (cadastre) par le bord du toit mesuré au LiDAR.
     lignes[i] correspond au mur anneau[i] -> anneau[i+1] (pas de fusion). */
  function controlerAnneau(anneau, lignes) {
    const N = anneau.length;
    const toit = calculerAnneau(lignes, 0);
    return anneau.map((a, i) => {
      const b = anneau[(i + 1) % N];
      const u = unit(sub(b, a)), n = [u[1], -u[0]];
      const milieu = mul(add(a, b), 0.5);
      const l = lignes[i];
      const res = { index: i, type: l.type, longueur: len(sub(b, a)), n, milieu, mesure: l.mesure,
        rampe: l.rampe, devant: l.devant };
      if (l.mesure && l.type !== 'coupe') {
        res.decalage = l.c - dot(l.n, milieu);
        res.angle = Math.acos(Math.min(1, Math.abs(dot(l.n, n)))) * 180 / Math.PI;
        res.sigma = l.sigma;
      }
      const prev = lignes[(i - 1 + N) % N], next = lignes[(i + 1) % N];
      if (l.mesure && prev.mesure && next.mesure) res.toit = toit.murs[i].longueur;
      return res;
    });
  }

  function orientation(az) {
    const huit = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
    const quatre = ['Nord', 'Est', 'Sud', 'Ouest'];
    return {
      degres: Math.round(az) % 360,
      huit: huit[Math.round(az / 45) % 8],
      quatre: quatre[Math.round(az / 90) % 4]
    };
  }

  /* ---------- Hauteurs (LiDAR HD, hauteur au-dessus du sol) ---------- */
  const quantile = (v, q) => { const t = v.slice().sort((x, y) => x - y); return t[Math.min(t.length - 1, Math.max(0, Math.round(q * (t.length - 1))))]; };

  /* Hauteur du dessus du toit à l'aplomb du mur a-b (n = normale extérieure).
     Pour chaque point du mur : 3 mesures côté intérieur (0,75 / 1,25 / 1,75 m),
     prolongées jusqu'au nu du mur. Renvoie bas / haut / médiane le long du mur. */
  /* Hauteur du toit au nu du mur en un point p, mesurée du côté opposé à n
     (3 mesures à 0,75 / 1,25 / 1,75 m, prolongées jusqu'au mur). NaN si rien de mesurable. */
  function hauteurAuMur(g, p, n) {
    const S = [0.75, 1.25, 1.75], H = S.map(d => hauteurEn(g, p[0] - n[0] * d, p[1] - n[1] * d));
    if (H.some(Number.isNaN)) return NaN;
    const ms = 1.25, mh = (H[0] + H[1] + H[2]) / 3;
    const pente = ((S[0] - ms) * (H[0] - mh) + (S[2] - ms) * (H[2] - mh)) / 0.5;
    return Math.abs(pente) <= 1.5 ? mh - pente * ms : H[0];
  }

  /* Hauteur d'un mur a -> b (n = normale extérieure), le long du mur tous les 25 cm.
     Renvoie bas / haut / médiane, la surface brute, et si voisin = true la partie du mur
     qui dépasse du toit du bâtiment collé (surfaceDessus). */
  function hauteurMur(g, a, b, n, voisin = false) {
    const L = len(sub(b, a));
    if (!g || L < 0.6) return null;
    const u = unit(sub(b, a)), vals = [], dessus = [];
    for (let t = 0.3; t <= L - 0.3 + 1e-9; t += 0.25) {
      const p = add(a, mul(u, t));
      const h0 = hauteurAuMur(g, p, n);
      if (Number.isNaN(h0) || h0 <= 1) continue;
      vals.push(h0);
      if (voisin) {
        let hv = hauteurAuMur(g, p, [-n[0], -n[1]]);
        if (Number.isNaN(hv) || hv < 1) hv = 0;
        dessus.push(h0 - hv > 0.5 ? h0 - hv : 0);
      }
    }
    if (vals.length < 3) return null;
    const moy = v => v.reduce((x, y) => x + y, 0) / v.length;
    const couverture = Math.min(1, vals.length * 0.25 / Math.max(0.25, L - 0.6));
    const r = { bas: quantile(vals, 0.1), haut: quantile(vals, 0.9), mediane: quantile(vals, 0.5), n: vals.length,
      surface: moy(vals) * L, couverture };
    if (voisin) r.surfaceDessus = moy(dessus) * L;
    return r;
  }

  /* Hauteur du bâtiment collé de l'autre côté du mur a -> b (n = normale extérieure).
     Mesurée entre 1,5 et 3 m du mur : plus près, le LiDAR mélange le voisin et notre façade.
     Renvoie la médiane le long du mur (0 si rien de bâti), ou null si pas de données. */
  function hauteurVoisin(g, a, b, n) {
    const L = len(sub(b, a));
    if (!g || L < 0.6) return null;
    const u = unit(sub(b, a)), vals = [];
    for (let t = 0.3; t <= L - 0.3 + 1e-9; t += 0.25) {
      const p = add(a, mul(u, t));
      const H = [1.5, 2, 2.5, 3].map(d => hauteurEn(g, p[0] + n[0] * d, p[1] + n[1] * d)).filter(v => !Number.isNaN(v));
      if (H.length < 2) continue;
      const m = quantile(H, 0.5);
      vals.push(m < 1 ? 0 : m);
    }
    return vals.length >= 3 ? quantile(vals, 0.5) : null;
  }

  /* Découpe chaque mur selon la présence d'un bâtiment collé : un mur en partie mitoyen
     devient deux (ou plus) murs, la limite étant le bout du bâtiment voisin.
     Un point du mur est mitoyen s'il se projette sur un bord voisin presque parallèle,
     à moins de "seuil" mètres. Les morceaux de moins de "mini" sont rattachés à leurs voisins. */
  function decouperMitoyens(anneau, trou, voisins, seuil, mini = 0.5) {
    const segs = [];
    for (const r of voisins) for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length], l = len(sub(b, a));
      if (l > 0.01) segs.push({ a, b, l, u: unit(sub(b, a)) });
    }
    const base = trou ? 'cour' : 'facade', N = anneau.length;
    const sommets = [], types = [];
    for (let i = 0; i < N; i++) {
      const a = anneau[i], b = anneau[(i + 1) % N], L = len(sub(b, a));
      sommets.push(a);
      if (L < 1e-6) { types.push(base); continue; }
      const u = unit(sub(b, a));
      const proches = segs.filter(sg => Math.abs(u[0] * sg.u[1] - u[1] * sg.u[0]) < 0.34 && // < 20°
        Math.min(distSegment(sg.a, a, b), distSegment(sg.b, a, b), distSegment(a, sg.a, sg.b), distSegment(b, sg.a, sg.b)) < seuil + 0.01);
      const pas = 0.05, K = Math.max(1, Math.round(L / pas));
      const drap = [];
      for (let k = 0; k < K; k++) {
        const p = add(a, mul(u, (k + 0.5) * L / K));
        drap.push(proches.some(sg => {
          const t = dot(sub(p, sg.a), sg.u);
          if (t < -1e-6 || t > sg.l + 1e-6) return false;
          const q = add(sg.a, mul(sg.u, t));
          return len(sub(p, q)) < seuil;
        }));
      }
      // suites de points de même nature
      let runs = [];
      for (let k = 0; k < K; k++) {
        if (runs.length && runs[runs.length - 1].m === drap[k]) runs[runs.length - 1].n++;
        else runs.push({ m: drap[k], n: 1 });
      }
      // les suites trop courtes prennent la nature de leurs voisines
      for (;;) {
        if (runs.length <= 1) break;
        let kmin = -1, nmin = Infinity;
        runs.forEach((r, k) => { if (r.n * L / K < mini && r.n < nmin) { nmin = r.n; kmin = k; } });
        if (kmin < 0) break;
        runs[kmin].m = !runs[kmin].m;
        const fus = [];
        for (const r of runs) { if (fus.length && fus[fus.length - 1].m === r.m) fus[fus.length - 1].n += r.n; else fus.push({ m: r.m, n: r.n }); }
        runs = fus;
      }
      let k0 = 0;
      runs.forEach((r, k) => {
        if (k > 0) sommets.push(add(a, mul(u, k0 * L / K)));
        types.push(r.m ? 'mitoyen' : base);
        k0 += r.n;
      });
    }
    return { sommets, types };
  }

  /* Hauteur maximale (faîtage) et minimale du toit dans l'emprise, à 0,5 m des murs. */
  function hauteursToit(g, anneaux) {
    if (!g) return null;
    const vals = [];
    const xs = anneaux[0].map(p => p[0]), ys = anneaux[0].map(p => p[1]);
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += g.res) {
      for (let y = Math.min(...ys); y <= Math.max(...ys); y += g.res) {
        if (!dansPolygone([x, y], anneaux)) continue;
        if ([[0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]].some(d => !dansPolygone([x + d[0], y + d[1]], anneaux))) continue;
        const h = hauteurEn(g, x, y);
        if (!Number.isNaN(h)) vals.push(h);
      }
    }
    if (vals.length < 4) return null;
    return { max: quantile(vals, 0.98), min: quantile(vals, 0.05), n: vals.length };
  }

  /* ---------- Pans de toiture ----------
     Le toit (cellules LiDAR de 0,5 m dans l'emprise) est découpé en surfaces planes par croissance
     de régions. Pour chaque pan : pente, sens de la pente, surface au sol et surface réelle. */
  function ajusterPlan(P) { // z = a x + b y + c (coordonnées locales), moindres carrés
    let sx = 0, sy = 0, sz = 0, n = P.length;
    for (const q of P) { sx += q[0]; sy += q[1]; sz += q[2]; }
    const mx = sx / n, my = sy / n, mz = sz / n;
    let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
    for (const q of P) { const x = q[0] - mx, y = q[1] - my, z = q[2] - mz; xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z; }
    const det = xx * yy - xy * xy;
    if (Math.abs(det) < 1e-9) return null;
    const a = (xz * yy - yz * xy) / det, b = (yz * xx - xz * xy) / det, c = mz - a * mx - b * my;
    let r = 0;
    for (const q of P) { const e = q[2] - (a * q[0] + b * q[1] + c); r += e * e; }
    return { a, b, c, rms: Math.sqrt(r / n) };
  }
  const normale = pl => { const k = Math.hypot(pl.a, pl.b, 1); return [-pl.a / k, -pl.b / k, 1 / k]; };
  const angle = (n1, n2) => Math.acos(Math.min(1, Math.abs(n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]))) * 180 / Math.PI;

  function pansToiture(g, anneaux, emprise) {
    if (!g) return null;
    const xs = anneaux[0].map(p => p[0]), ys = anneaux[0].map(p => p[1]);
    const i1 = Math.max(0, Math.floor((Math.min(...xs) - g.x1) / g.res)), i2 = Math.min(g.w - 1, Math.ceil((Math.max(...xs) - g.x1) / g.res));
    const j1 = Math.max(0, Math.floor((g.y2 - Math.max(...ys)) / g.res)), j2 = Math.min(g.h - 1, Math.ceil((g.y2 - Math.min(...ys)) / g.res));
    const W = i2 - i1 + 1, H = j2 - j1 + 1;
    const ox = g.x1 + i1 * g.res, oy = g.y2 - j1 * g.res; // origine locale
    const cel = new Array(W * H).fill(null);
    let dedans = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const X = ox + (i + 0.5) * g.res, Y = oy - (j + 0.5) * g.res;
      if (!dansPolygone([X, Y], anneaux)) continue;
      dedans++;
      const z = g.data[(j1 + j) * g.w + (i1 + i)];
      if (Number.isNaN(z) || z < 1) continue;
      cel[j * W + i] = { i, j, x: (i + 0.5) * g.res, y: -(j + 0.5) * g.res, z, X, Y, pan: -1 };
    }
    if (dedans < 8) return null;
    const voisins4 = c => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(d => {
      const i = c.i + d[0], j = c.j + d[1];
      return i >= 0 && j >= 0 && i < W && j < H ? cel[j * W + i] : null;
    }).filter(Boolean);
    // plan local de chaque cellule (fenêtre 3 x 3)
    const liste = cel.filter(Boolean);
    for (const c of liste) {
      const P = [];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const i = c.i + di, j = c.j + dj;
        const v = i >= 0 && j >= 0 && i < W && j < H ? cel[j * W + i] : null;
        if (v) P.push([v.x, v.y, v.z]);
      }
      c.plan = P.length >= 6 ? ajusterPlan(P) : null;
      c.n = c.plan ? normale(c.plan) : null;
    }
    // croissance de régions
    const graines = liste.filter(c => c.plan && c.plan.rms < 0.07).sort((a, b) => a.plan.rms - b.plan.rms);
    const pans = [];
    for (const gr of graines) {
      if (gr.pan !== -1) continue;
      const id = pans.length, membres = [gr];
      let pl = gr.plan, nr = gr.n;
      gr.pan = id;
      const file = [gr];
      while (file.length) {
        const c = file.shift();
        for (const v of voisins4(c)) {
          if (v.pan !== -1) continue;
          const d = Math.abs(v.z - (pl.a * v.x + pl.b * v.y + pl.c));
          const ok = v.n && v.plan.rms < 0.12 ? (d < 0.2 && angle(v.n, nr) < 15) : d < 0.12;
          if (!ok) continue;
          v.pan = id; membres.push(v); file.push(v);
          if (membres.length % 25 === 0) {
            const np = ajusterPlan(membres.map(m => [m.x, m.y, m.z]));
            if (np) { pl = np; nr = normale(np); }
          }
        }
      }
      if (membres.length * g.res * g.res < 2) { membres.forEach(m => { m.pan = -2; }); continue; }
      pans.push({ id, membres, plan: ajusterPlan(membres.map(m => [m.x, m.y, m.z])) || pl });
    }
    liste.forEach(c => { if (c.pan === -2) c.pan = -1; });
    // cellules restantes : rattachées au pan voisin si elles sont sur son plan
    for (let passe = 0; passe < 4; passe++) {
      for (const c of liste) {
        if (c.pan !== -1) continue;
        let best = -1, bd = 0.35;
        for (const v of voisins4(c)) {
          if (v.pan < 0) continue;
          const pl = pans.find(p => p.id === v.pan).plan, d = Math.abs(c.z - (pl.a * c.x + pl.b * c.y + pl.c));
          if (d < bd) { bd = d; best = v.pan; }
        }
        if (best >= 0) { c.pan = best; pans.find(p => p.id === best).membres.push(c); }
      }
    }
    // fusion des pans voisins quasi coplanaires (coupés par une cheminée, une lucarne…)
    for (let change = true; change;) {
      change = false;
      for (const A of pans) for (const B of pans) {
        if (A === B || !A.membres.length || !B.membres.length) continue;
        if (angle(normale(A.plan), normale(B.plan)) > 6) continue;
        const touche = A.membres.some(c => voisins4(c).some(v => v.pan === B.id));
        if (!touche) continue;
        const ecart = B.membres.reduce((t, c) => t + Math.abs(c.z - (A.plan.a * c.x + A.plan.b * c.y + A.plan.c)), 0) / B.membres.length;
        if (ecart > 0.25) continue;
        B.membres.forEach(c => { c.pan = A.id; A.membres.push(c); });
        B.membres = [];
        A.plan = ajusterPlan(A.membres.map(m => [m.x, m.y, m.z])) || A.plan;
        change = true;
      }
    }
    const k = emprise / (dedans * g.res * g.res); // corrige l'effet d'escalier du bord
    const res = pans.filter(p => p.membres.length).map(p => {
      const nrm = normale(p.plan), pente = Math.acos(nrm[2]) * 180 / Math.PI;
      const sol = p.membres.length * g.res * g.res * k;
      const cx = p.membres.reduce((t, c) => t + c.X, 0) / p.membres.length, cy = p.membres.reduce((t, c) => t + c.Y, 0) / p.membres.length;
      const desc = Math.hypot(p.plan.a, p.plan.b) > 1e-6 ? unit([-p.plan.a, -p.plan.b]) : null; // sens de la descente
      return { id: p.id, pente, sol, reelle: sol / Math.cos(pente * Math.PI / 180), centre: [cx, cy], descente: desc,
        hauteur: p.membres.reduce((t, c) => t + c.z, 0) / p.membres.length, cellules: p.membres.map(c => [c.X, c.Y]),
        planL93: { a: p.plan.a, b: p.plan.b, c: p.plan.c - p.plan.a * ox - p.plan.b * oy } }; // z = a·X + b·Y + c (Lambert 93)
    }).sort((a, b) => b.reelle - a.reelle);
    // la toiture couvre toute l'emprise, jusqu'au nu extérieur des murs : les zones non classées
    // (édicules, cheminées, bruit) sont réparties entre les pans au prorata de leur surface
    const classe = res.reduce((t, p) => t + p.sol, 0);
    const plat = res.filter(p => p.pente < 7).reduce((t, p) => t + p.sol, 0);
    // terrasse : le plus grand pan est plat et les pans plats dominent parmi les pans significatifs
    // (les petits morceaux en pente sont des édicules, acrotères, gaines : bruit du relevé)
    const sig = res.filter(p => p.sol >= 8), sigS = sig.reduce((t, p) => t + p.sol, 0);
    const platSig = sig.filter(p => p.pente < 7).reduce((t, p) => t + p.sol, 0);
    const terrasse = classe > 0 && (plat / classe >= 0.7 || (res[0] && res[0].pente < 7 && sigS > 0 && platSig / sigS >= 0.55));
    // niveaux de la terrasse (un immeuble peut avoir plusieurs toits plats à des hauteurs différentes)
    const niveaux = terrasse ? res.filter(p => p.pente < 7 && p.sol >= 8).map(p => ({ hauteur: p.hauteur, cellules: p.cellules })) : [];
    const autres = Math.max(0, emprise - classe);
    if (classe > 0) res.forEach(p => {
      p.solMesure = p.sol;
      p.sol = p.sol * emprise / classe;
      p.reelle = p.pente < 7 ? p.sol : p.sol / Math.cos(p.pente * Math.PI / 180);
    });
    const hPlat = terrasse ? res.find(p => p.pente < 7).hauteur : null;
    return { pans: res, autres, terrasse, hauteurTerrasse: hPlat, niveaux, pas: g.res };
  }

  /* Toit à la Mansart (immeuble haussmannien) : corniche, brisis raide (70°) puis terrasson presque plat.
     Ajusté aux mesures LiDAR et retenu seulement s'il colle nettement mieux qu'un toit ordinaire.
     Le LiDAR, vu d'avion, voit mal le brisis : ses pans le sous-estiment, d'où ce modèle. */
  function mansart(g, anneaux, pans, emprise) {
    if (!g || !pans || !pans.length) return null;
    const sP = pans.reduce((t, p) => t + p.sol, 0);
    if (!(sP > 0) || pans.filter(p => p.pente < 30).reduce((t, p) => t + p.sol, 0) / sP < 0.7) return null;
    const rings = anneaux.map(a => a.sommets);
    const libres = anneaux.flatMap(an => an.murs.filter(m => m.type !== 'mitoyen' && m.type !== 'coupe')
      .map(m => [an.sommets[m.index], an.sommets[(m.index + 1) % an.sommets.length]]));
    if (!libres.length) return null;
    const dist = (x, y) => Math.min(...libres.map(s => distSegment([x, y], s[0], s[1])));
    const xs = rings[0].map(p => p[0]), ys = rings[0].map(p => p[1]);
    const X1 = Math.min(...xs), X2 = Math.max(...xs), Y1 = Math.min(...ys), Y2 = Math.max(...ys);
    const ech = [];
    for (let x = X1 + 0.25; x < X2; x += 0.5) for (let y = Y1 + 0.25; y < Y2; y += 0.5) {
      if (!dansPolygone([x, y], rings)) continue;
      const z = hauteurEn(g, x, y); if (Number.isNaN(z) || z < 1) continue;
      ech.push([dist(x, y), z]);
    }
    const quant = (a, q) => { a = a.slice().sort((u, w) => u - w); return a[Math.min(a.length - 1, Math.floor(q * a.length))]; };
    const bas = ech.filter(e => e[0] < 0.5).map(e => e[1]), hauts = ech.filter(e => e[0] > 1).map(e => e[1]);
    if (ech.length < 40 || bas.length < 8 || hauts.length < 20) return null;
    const hE = quant(bas, 0.5), hTop = quant(hauts, 0.95);
    if (!(hTop - hE >= 1.5)) return null;
    const tB = Math.tan(70 * Math.PI / 180);
    const modele = (d, hB, tT) => Math.min(hE + d * tB, hB + Math.max(0, d - (hB - hE) / tB) * tT, hTop);
    const err = (hB, tT) => ech.reduce((t, e) => t + Math.min(2, Math.abs(modele(e[0], hB, tT) - e[1])), 0) / ech.length;
    let best = null, sans = Infinity; // sans = meilleur toit ordinaire (versants depuis la corniche)
    for (const a of [0, 3, 6, 10, 15, 20, 25, 30, 40, 50]) {
      const tT = Math.tan(a * Math.PI / 180);
      sans = Math.min(sans, err(hE, tT));
      if (a > 30) continue;
      for (let hB = hE + 1; hB <= hTop + 1e-6; hB += 0.2) { const e = err(hB, tT); if (!best || e < best.e) best = { e, hB, tT, a }; }
    }
    if (!best || best.hB - hE < 1.2 || best.e > 0.8 || best.e > 0.8 * sans) return null;
    const dB = (best.hB - hE) / tB, h = (x, y) => modele(dist(x, y), best.hB, best.tT);
    // surfaces : échantillonnage fin de l'emprise, ramené à l'emprise exacte
    const pas = emprise > 2000 ? 0.5 : 0.25, kT = 1 / Math.cos(best.a * Math.PI / 180);
    let nB = 0, nT = 0, rT = 0;
    for (let x = X1 + pas / 2; x < X2; x += pas) for (let y = Y1 + pas / 2; y < Y2; y += pas) {
      if (!dansPolygone([x, y], rings)) continue;
      const d = dist(x, y);
      if (d < dB) { nB++; continue; }
      nT++; rT += h(x, y) >= hTop - 1e-6 ? 1 : kT;
    }
    const k = emprise / ((nB + nT) || 1);
    const solB = nB * k, solT = nT * k;
    return {
      hE, hB: best.hB, hTop, pente: best.a, dB, dist, h,
      pans: [
        { lettre: 'B', nom: 'Brisis (partie raide, au-dessus de la corniche)', pente: 70, sol: solB, reelle: solB / Math.cos(70 * Math.PI / 180), couleur: '#8a94a3' },
        { lettre: 'T', nom: 'Terrasson (haut du toit)', pente: best.a, sol: solT, reelle: rT * k, couleur: '#6b7280' }
      ]
    };
  }

  /* Grille compacte (décimètres, Int16, base64) pour l'enregistrement local. */
  function compacter(g) {
    const t = new Int16Array(g.data.length);
    for (let k = 0; k < t.length; k++) t[k] = Number.isNaN(g.data[k]) ? -32768 : Math.round(g.data[k] * 10);
    const o = new Uint8Array(t.buffer); let bin = '';
    for (let k = 0; k < o.length; k += 8192) bin += String.fromCharCode.apply(null, o.subarray(k, k + 8192));
    return { x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, res: g.res, w: g.w, h: g.h, b64: btoa(bin) };
  }
  function decompacter(c) {
    const bin = atob(c.b64), o = new Uint8Array(bin.length);
    for (let k = 0; k < o.length; k++) o[k] = bin.charCodeAt(k);
    const t = new Int16Array(o.buffer), data = new Float32Array(t.length);
    for (let k = 0; k < t.length; k++) data[k] = t[k] === -32768 ? NaN : t[k] / 10;
    return { x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2, res: c.res, w: c.w, h: c.h, data };
  }

  /* Murs extérieurs regroupés par orientation (Nord, Sud, Est, Ouest, comme la méthode 3CL du DPE).
     Murs comptés : façades sur rue et sur cour. Pour un mitoyen dont le voisin est plus bas, seule la partie
     au-dessus du voisin est comptée (surface, pas longueur), marquée « (haut) ». Accepte les murs de plusieurs bâtiments.
     details : chaque mur avec sa longueur et sa surface. */
  const ORDRE_4 = ['Nord', 'Sud', 'Est', 'Ouest'];
  function parOrientation(murs) {
    const g = new Map(ORDRE_4.map(o => [o, { orientation: o, murs: [], details: [], longueur: 0, surface: 0, sansH: 0 }]));
    for (const m of murs) {
      if (m.type === 'coupe') continue;
      const e = g.get(m.orientation.quatre), nom = m.etiquette || String(m.numero);
      if (m.type === 'mitoyen') {
        if (m.surfFacade > 0.05) { e.murs.push(nom + ' (haut)'); e.details.push({ nom, numero: m.numero, type: m.type, haut: true, longueur: null, surface: m.surfFacade }); e.surface += m.surfFacade; }
        continue;
      }
      e.murs.push(nom);
      e.details.push({ nom, numero: m.numero, type: m.type, longueur: m.longueur, surface: m.surfFacade });
      e.longueur += m.longueur;
      if (m.surfFacade != null) e.surface += m.surfFacade; else e.sansH++;
    }
    return ORDRE_4.map(o => g.get(o)).filter(e => e.murs.length);
  }

  return {
    parOrientation, hauteurMur, hauteurAuMur, hauteurVoisin, decouperMitoyens, quantile, distSegment, hauteursToit, pansToiture, mansart, compacter, decompacter, hauteurEn,
    REG, nettoyer, simplifier, orienter, aireSignee, dansAnneau, dansPolygone,
    partDonnees, affinerAnneau, calculerAnneau, controlerAnneau, orientation, len, sub, add, mul, dot, unit
  };
})();
