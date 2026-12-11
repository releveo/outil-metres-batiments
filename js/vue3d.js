/* Aperçu 3D : toit tel que mesuré au LiDAR HD, murs du cadastre colorés par type,
   sol en photo aérienne IGN. Aucune forme de toit n'est inventée. */
const VUE3D = (() => {
  const M = MESURE;
  const LIBS = [
    'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js',
    'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js',
    'https://cdn.jsdelivr.net/npm/d3-delaunay@6.0.4/dist/d3-delaunay.min.js'
  ];
  let pret = null;
  const charger = () => pret || (pret = LIBS.reduce((p, src) => p.then(() => new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = () => ko(new Error('Chargement 3D impossible (' + src.split('/').pop() + ')'));
    document.head.appendChild(s);
  })), Promise.resolve()));

  let scene = null; // état courant : { renderer, anim, ... }

  /* Hauteur du dessus du toit au nu du mur, au point p (n = normale extérieure). */
  function hauteurBord(g, p, n) {
    const S = [0.75, 1.25, 1.75], H = S.map(d => M.hauteurEn(g, p[0] - n[0] * d, p[1] - n[1] * d));
    if (H.some(Number.isNaN)) return NaN;
    const mh = (H[0] + H[1] + H[2]) / 3, pente = ((S[0] - 1.25) * (H[0] - mh) + (S[2] - 1.25) * (H[2] - mh)) / 0.5;
    return Math.abs(pente) <= 1.5 ? mh - pente * 1.25 : H[0];
  }

  /* Photo du sol : tuiles IGN très haute résolution (≈ 7 cm) là où elles existent,
     sinon photo habituelle (20 cm). Les tuiles (Web Mercator) sont assemblées dans une image,
     puis plaquées sur le sol en Lambert 93 point par point. */
  const urlTuile = (couche, z, x, y) => 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=' + couche +
    '&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX=' + z + '&TILEROW=' + y + '&TILECOL=' + x + '&FORMAT=image/jpeg';
  const image = src => new Promise(ok => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => ok(im); im.onerror = () => ok(null); im.src = src; });
  const pxMerc = (lon, lat, z) => {
    const n = 256 * 2 ** z, l = lat * Math.PI / 180;
    return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(l) + 1 / Math.cos(l)) / Math.PI) / 2 * n];
  };
  async function textureSol(x1, y1, x2, y2) {
    const coins = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(p => GEO.versWGS(p[0], p[1]));
    const lons = coins.map(c => c[0]), lats = coins.map(c => c[1]);
    const cl = (lons[0] + lons[2]) / 2, ct = (lats[0] + lats[2]) / 2;
    // très haute résolution disponible ici ?
    let z = 20, couche = 'THR.ORTHOIMAGERY.ORTHOPHOTOS';
    const [tx, ty] = pxMerc(cl, ct, 20).map(v => Math.floor(v / 256));
    if (!(await image(urlTuile(couche, 20, tx, ty)))) { couche = 'ORTHOIMAGERY.ORTHOPHOTOS'; z = 19; }
    const plage = zz => {
      const a = pxMerc(Math.min(...lons), Math.max(...lats), zz), b = pxMerc(Math.max(...lons), Math.min(...lats), zz);
      return { i1: Math.floor(a[0] / 256), j1: Math.floor(a[1] / 256), i2: Math.floor(b[0] / 256), j2: Math.floor(b[1] / 256) };
    };
    let P = plage(z);
    while ((P.i2 - P.i1 + 1) * (P.j2 - P.j1 + 1) > 64 && z > 16) { z--; P = plage(z); }
    const W = (P.i2 - P.i1 + 1) * 256, H = (P.j2 - P.j1 + 1) * 256;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d');
    cx.fillStyle = '#d6dbe1'; cx.fillRect(0, 0, W, H);
    const taches = [];
    for (let j = P.j1; j <= P.j2; j++) for (let i = P.i1; i <= P.i2; i++) taches.push((async () => {
      let im = await image(urlTuile(couche, z, i, j));
      if (im) { cx.drawImage(im, (i - P.i1) * 256, (j - P.j1) * 256); return; }
      if (couche === 'ORTHOIMAGERY.ORTHOPHOTOS') return;
      // tuile très haute résolution absente : morceau (agrandi) de la photo habituelle
      const dz = Math.max(0, z - 19), f = 2 ** dz;
      im = await image(urlTuile('ORTHOIMAGERY.ORTHOPHOTOS', z - dz, i >> dz, j >> dz));
      if (im) cx.drawImage(im, (i % f) * 256 / f, (j % f) * 256 / f, 256 / f, 256 / f, (i - P.i1) * 256, (j - P.j1) * 256, 256, 256);
    })());
    await Promise.all(taches);
    const texture = new THREE.CanvasTexture(cv);
    texture.anisotropy = 8;
    return {
      texture,
      uv: (lon, lat) => { const p = pxMerc(lon, lat, z); return [(p[0] - P.i1 * 256) / W, 1 - (p[1] - P.j1 * 256) / H]; }
    };
  }

  function construire(bat, r, g, COULEURS, hspm, niveaux, ox, oy, avecNom) {
    const rings = r.anneaux.map(a => a.sommets);
    const xs = rings[0].map(p => p[0]), ys = rings[0].map(p => p[1]);
    const taille = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const loc = (p, h) => new THREE.Vector3(p[0] - ox, h, -(p[1] - oy));

    // Hauteur de repli : médiane des murs mesurés
    const hs = r.murs.filter(m => m.hauteur).map(m => m.hauteur.mediane).sort((a, b) => a - b);
    const hRepli = hs.length ? hs[Math.floor(hs.length / 2)] : (bat.ign && bat.ign.hauteur) || 6;

    const groupe = new THREE.Group();

    /* ----- Points du bord (tous les 0,5 m) avec leur hauteur ----- */
    const bords = r.anneaux.map(an => {
      const pts = [];
      const N = an.sommets.length;
      an.murs.forEach(m => {
        const a = an.sommets[m.index], b = an.sommets[(m.index + 1) % N];
        const L = m.longueur, u = M.unit(M.sub(b, a)), k = Math.max(1, Math.ceil(L / 0.5));
        for (let i = 0; i < k; i++) {
          const t = (i / k) * L, p = M.add(a, M.mul(u, t));
          const tc = Math.min(Math.max(t, 0.3), Math.max(0.3, L - 0.3));
          let h = g ? hauteurBord(g, M.add(a, M.mul(u, tc)), m.n) : NaN;
          if (Number.isNaN(h) || h < 1) h = m.hauteur ? m.hauteur.mediane : hRepli;
          pts.push({ p, h, mur: m });
        }
      });
      // lissage : médiane glissante sur 2,5 m pour gommer le bruit du LiDAR au bord du toit
      const brut = pts.map(q => q.h), K = 2;
      pts.forEach((q, i) => {
        const f = [];
        for (let d = -K; d <= K; d++) f.push(brut[(i + d + brut.length) % brut.length]);
        f.sort((x, y) => x - y);
        q.h = f[K];
      });
      return pts;
    });
    // toiture-terrasse : toit plat à la hauteur de la terrasse (édicules et bruit LiDAR gommés)
    const hT = r.toiture && r.toiture.terrasse ? r.toiture.hauteurTerrasse : null;
    // chaque point prend la hauteur du toit plat le plus proche (plusieurs niveaux possibles)
    const pasNv = r.toiture ? r.toiture.pas : 0.5, carteN = new Map();
    if (hT) (r.toiture.niveaux || []).forEach(n => n.cellules.forEach(q => carteN.set(Math.floor(q[0] / pasNv) + ',' + Math.floor(q[1] / pasNv), n.hauteur)));
    const hNiveau = (x, y) => {
      if (!carteN.size) return hT;
      const i = Math.floor(x / pasNv), j = Math.floor(y / pasNv);
      // vote dans un carré de 3,5 m : limite entre deux niveaux lissée (pas d'escalier)
      for (let d = 3; d <= 30; d++) {
        const votes = new Map();
        for (let di = -d; di <= d; di++) for (let dj = -d; dj <= d; dj++) {
          if (d > 3 && Math.max(Math.abs(di), Math.abs(dj)) !== d) continue;
          const h = carteN.get((i + di) + ',' + (j + dj)); if (h != null) votes.set(h, (votes.get(h) || 0) + 1);
        }
        if (votes.size) return [...votes].sort((u, w) => w[1] - u[1])[0][0];
      }
      return hT;
    };
    if (hT) bords.forEach(b => b.forEach(q => { q.h = hNiveau(q.p[0], q.p[1]); }));

    /* ----- Toit en pente dessiné pan par pan : chaque point prend la hauteur du plan de son pan
       (plan ajusté aux mesures LiDAR, le même qui donne pente et surface dans le tableau).
       Cheminées et lucarnes sont gommées ; un creux réel (brisis de Mansard, cour) est gardé tel que relevé.
       Si les pans ne couvrent pas assez le toit, on garde le toit brut du LiDAR. ----- */
    const pansT = r.toiture && !hT ? r.toiture.pans : [];
    const pasT = r.toiture ? r.toiture.pas : 0.5;
    const couvert = pansT.reduce((t, p) => t + (p.solMesure || p.sol), 0) / (r.aire || 1);
    const enPlans = g && pansT.length > 0 && pansT.every(p => p.planL93) && couvert >= 0.6;
    const carteT = new Map();
    const zMaxT = r.toit ? r.toit.max : Math.max(...bords.flatMap(b => b.map(q => q.h)));
    if (enPlans) pansT.filter(p => (p.solMesure || p.sol) >= 4).forEach(p => p.cellules.forEach(q => carteT.set(Math.floor(q[0] / pasT) + ',' + Math.floor(q[1] / pasT), p)));
    const panPres = (x, y, R) => {
      const i = Math.floor(x / pasT), j = Math.floor(y / pasT);
      // pan majoritaire dans un carré de 2,5 m : frontière entre pans lissée (pas de dents de scie)
      const votes = new Map();
      for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {
        const p = carteT.get((i + di) + ',' + (j + dj)); if (p) votes.set(p, (votes.get(p) || 0) + (di === 0 && dj === 0 ? 1.5 : 1));
      }
      if (votes.size) return [...votes].sort((u, v) => v[1] - u[1])[0][0];
      for (let d = 3; d <= R; d++) for (let di = -d; di <= d; di++) for (let dj = -d; dj <= d; dj++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== d) continue;
        const p = carteT.get((i + di) + ',' + (j + dj)); if (p) return p;
      }
      return null;
    };
    const aplanir = (x, y, hL) => {
      const p = panPres(x, y, 4); if (!p) return hL;
      const z = p.planL93.a * x + p.planL93.b * y + p.planL93.c;
      if (!(z > 0.5 && z <= zMaxT + 0.3)) return hL; // jamais au-dessus du point le plus haut mesuré
      if (Number.isNaN(hL)) return panPres(x, y, 1) === p ? z : hL; // sans mesure : seulement au cœur du pan
      return z - hL > 0.8 ? hL : z; // nettement plus bas que le plan : vrai creux, on garde la mesure
    };
    if (enPlans) bords.forEach(b => b.forEach(q => { q.h = aplanir(q.p[0], q.p[1], q.h); }));

    /* ----- Toit à la Mansart (immeuble haussmannien) : corniche, brisis raide puis terrasson presque plat.
       Retenu seulement si ce modèle colle nettement mieux aux mesures LiDAR qu'un toit ordinaire. ----- */
    const mansart = g && !hT && r.toiture && r.toiture.mansart; // toit à la Mansart (calculé avec les surfaces)
    if (mansart) bords.forEach(b => b.forEach(q => { q.h = mansart.h(q.p[0], q.p[1]); }));

    /* ----- Toit : triangulation des points du bord + points LiDAR intérieurs ----- */
    const pts2 = [], hauts = [];
    bords.forEach(b => b.forEach(q => { pts2.push(q.p); hauts.push(q.h); }));
    // Mansart : ligne de brisis tracée parallèlement aux façades, pour un pli net
    if (mansart) bords.forEach(b => b.forEach(q => {
      if (q.mur.type === 'mitoyen') return;
      const p = M.sub(q.p, M.mul(q.mur.n, mansart.dB));
      if (!M.dansPolygone(p, rings) || Math.abs(mansart.dist(p[0], p[1]) - mansart.dB) > 0.05) return;
      pts2.push(p); hauts.push(mansart.hB);
    }));
    if (g) {
      const loin = (x, y) => [[0.35, 0], [-0.35, 0], [0, 0.35], [0, -0.35]].every(d => M.dansPolygone([x + d[0], y + d[1]], rings));
      for (let x = Math.min(...xs) + 0.25; x < Math.max(...xs); x += 0.5) {
        for (let y = Math.min(...ys) + 0.25; y < Math.max(...ys); y += 0.5) {
          if (!M.dansPolygone([x, y], rings) || !loin(x, y)) continue;
          if (mansart && mansart.dist(x, y) < mansart.dB + 0.35) continue;
          const h = mansart ? mansart.h(x, y) : hT ? hNiveau(x, y) : (enPlans ? aplanir(x, y, M.hauteurEn(g, x, y)) : M.hauteurEn(g, x, y));
          if (Number.isNaN(h)) continue;
          pts2.push([x, y]); hauts.push(h);
        }
      }
    }
    const del = d3.Delaunay.from(pts2);
    /* Toit d'une seule couleur ; chaque triangle garde le pan auquel il appartient
       pour l'allumer au survol de la souris. Arêtes tracées là où deux pans se rencontrent. */
    const pans = hT ? [] : (r.toiture ? r.toiture.pans : []);
    const pasP = r.toiture ? r.toiture.pas : 0.5;
    const carteP = new Map();
    pans.forEach(p => p.cellules.forEach(q => carteP.set(Math.floor(q[0] / pasP) + ',' + Math.floor(q[1] / pasP), p)));
    const panEn = (x, y) => {
      if (enPlans) return panPres(x, y, 4);
      const i = Math.floor(x / pasP), j = Math.floor(y / pasP);
      for (const [di, dj] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        const p = carteP.get((i + di) + ',' + (j + dj)); if (p) return p;
      }
      return null;
    };
    const C_TOIT = new THREE.Color(hT ? 0xb9bec6 : 0x9ca3ad), C_MARCHE = new THREE.Color(0x868d97);
    const cleTerrasse = { genre: 'terrasse' }, cleToit = { genre: 'toit' };
    const cleBrisis = { genre: 'brisis' }, cleTerrasson = { genre: 'terrasson' };
    const pos = [], cols = [], clesToit = [];
    const nT = del.triangles.length / 3, panDeTri = new Int32Array(nT).fill(-9); // -9 hors du bâtiment, -1 sans pan
    for (let t = 0; t < nT; t++) {
      const A = del.triangles[3 * t], B = del.triangles[3 * t + 1], C = del.triangles[3 * t + 2];
      const cx = (pts2[A][0] + pts2[B][0] + pts2[C][0]) / 3, cy = (pts2[A][1] + pts2[B][1] + pts2[C][1]) / 3;
      if (!M.dansPolygone([cx, cy], rings)) continue;
      let p = hT || mansart ? null : panEn(cx, cy), marche = false;
      if (mansart) {
        const cle = mansart.dist(cx, cy) < mansart.dB ? cleBrisis : cleTerrasson;
        panDeTri[t] = cle === cleBrisis ? 0 : 1; clesToit.push(cle);
        for (const k of [A, C, B]) { const w = loc(pts2[k], hauts[k]); pos.push(w.x, w.y, w.z); cols.push(C_TOIT.r, C_TOIT.g, C_TOIT.b); }
        continue;
      }
      if (enPlans || hT) { const hs = [hauts[A], hauts[B], hauts[C]]; if (Math.max(...hs) - Math.min(...hs) > 0.6) { marche = true; p = null; } }
      panDeTri[t] = p ? pans.indexOf(p) : -1;
      clesToit.push(marche ? null : hT ? cleTerrasse : (p || cleToit));
      const ct = marche ? C_MARCHE : C_TOIT;
      for (const k of [A, C, B]) { const v = loc(pts2[k], hauts[k]); pos.push(v.x, v.y, v.z); cols.push(ct.r, ct.g, ct.b); }
    }
    const geoToit = new THREE.BufferGeometry();
    geoToit.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geoToit.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geoToit.computeVertexNormals();
    const meshToit = new THREE.Mesh(geoToit, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    meshToit.userData = { cles: clesToit, base: Float32Array.from(cols) };
    groupe.add(meshToit);
    const aretes = [];
    for (let e = 0; e < del.halfedges.length; e++) {
      const o = del.halfedges[e]; if (o < e) continue; // bord extérieur ou arête déjà vue
      const k1 = panDeTri[Math.floor(e / 3)], k2 = panDeTri[Math.floor(o / 3)];
      if (k1 === -9 || k2 === -9 || k1 === k2) continue;
      const a1 = del.triangles[e], a2 = del.triangles[e % 3 === 2 ? e - 2 : e + 1];
      const v1 = loc(pts2[a1], hauts[a1] + 0.04), v2 = loc(pts2[a2], hauts[a2] + 0.04);
      aretes.push(v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
    }
    if (aretes.length) {
      const ga = new THREE.BufferGeometry();
      ga.setAttribute('position', new THREE.Float32BufferAttribute(aretes, 3));
      groupe.add(new THREE.LineSegments(ga, new THREE.LineBasicMaterial({ color: 0x4b525c })));
    }

    /* ----- Murs : bandes verticales du sol au toit, d'une seule couleur (couleur du type au survol) ----- */
    const posM = [], colM = [], clesMur = [];
    const C_MUR = new THREE.Color(0xe6e1d8);
    bords.forEach(b => {
      for (let i = 0; i < b.length; i++) {
        const q1 = b[i], q2 = b[(i + 1) % b.length];
        const a0 = loc(q1.p, 0), a1 = loc(q1.p, q1.h), b0 = loc(q2.p, 0), b1 = loc(q2.p, q2.h);
        posM.push(a0.x, a0.y, a0.z, b0.x, b0.y, b0.z, b1.x, b1.y, b1.z, a0.x, a0.y, a0.z, b1.x, b1.y, b1.z, a1.x, a1.y, a1.z);
        for (let k = 0; k < 6; k++) colM.push(C_MUR.r, C_MUR.g, C_MUR.b);
        clesMur.push(q1.mur, q1.mur);
      }
    });
    const gm = new THREE.BufferGeometry();
    gm.setAttribute('position', new THREE.Float32BufferAttribute(posM, 3));
    gm.setAttribute('color', new THREE.Float32BufferAttribute(colM, 3));
    gm.computeVertexNormals();
    const meshMurs = new THREE.Mesh(gm, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    meshMurs.userData = { cles: clesMur, base: Float32Array.from(colM) };
    groupe.add(meshMurs);

    /* ----- Arêtes : haut des murs et angles ----- */
    const traits = [];
    bords.forEach(b => b.forEach((q, i) => {
      const q2 = b[(i + 1) % b.length], a = loc(q.p, q.h), c = loc(q2.p, q2.h);
      traits.push(a.x, a.y, a.z, c.x, c.y, c.z);
    }));
    r.anneaux.forEach((an, ia) => an.murs.forEach(m => {
      const q = bords[ia].find(x => x.mur === m);
      const a = loc(q.p, 0), c = loc(q.p, q.h);
      traits.push(a.x, a.y, a.z, c.x, c.y, c.z);
    }));
    const geoTraits = new THREE.BufferGeometry();
    geoTraits.setAttribute('position', new THREE.Float32BufferAttribute(traits, 3));
    groupe.add(new THREE.LineSegments(geoTraits, new THREE.LineBasicMaterial({ color: 0x5b6470 })));

    /* ----- Niveaux saisis : un trait tous les HSPM, et la hauteur HSPM x niveaux en rouge ----- */
    const pasN = hspm > 0 ? hspm : (niveaux > 1 ? hRepli / niveaux : 0);
    if (pasN > 0 && niveaux > 0) {
      const lignes = [], dessus = [];
      for (let k = 1; k <= niveaux; k++) {
        const y = pasN * k, cible = k === niveaux && hspm > 0 ? dessus : lignes;
        if (k === niveaux && !(hspm > 0)) break;
        bords.forEach(b => b.forEach((q, i) => {
          const q2 = b[(i + 1) % b.length];
          if (cible === lignes && (q.h <= y || q2.h <= y)) return;
          const n = q.mur.n, a = loc(M.add(q.p, M.mul(n, 0.06)), y), c = loc(M.add(q2.p, M.mul(n, 0.06)), y);
          cible.push(a.x, a.y, a.z, c.x, c.y, c.z);
        }));
      }
      const ajout = (arr, coul) => {
        if (!arr.length) return;
        const gl = new THREE.BufferGeometry();
        gl.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
        const l = new THREE.LineSegments(gl, new THREE.LineBasicMaterial({ color: coul, depthTest: coul === 0xffffff }));
        l.renderOrder = 5; groupe.add(l);
      };
      ajout(lignes, 0xffffff);
      ajout(dessus, 0xdc2626);
    }

    /* ----- Nom du bâtiment (vue de plusieurs bâtiments) ----- */
    if (avecNom) {
      const cv = document.createElement('canvas'); cv.width = 512; cv.height = 64;
      const cx = cv.getContext('2d');
      cx.font = '600 30px ui-monospace, Menlo, monospace';
      const w = Math.min(500, cx.measureText(bat.nom).width + 28);
      cx.fillStyle = 'rgba(30,34,39,.92)'; cx.beginPath(); cx.roundRect((512 - w) / 2, 8, w, 48, 6); cx.fill();
      cx.lineWidth = 2; cx.strokeStyle = '#3fa7ff'; cx.stroke();
      cx.fillStyle = '#fff'; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText(bat.nom, 256, 33);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false, sizeAttenuation: false }));
      const c = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
      sp.position.copy(loc(c, (hT || (r.toit ? r.toit.max : hRepli)) + 4));
      sp.scale.set(0.32, 0.04, 1); sp.renderOrder = 12;
      groupe.add(sp);
    }

    // points d'accroche pour la mesure : angles des murs, au sol et en haut
    const cles = [];
    bords.forEach(b => b.forEach((q, i) => {
      if (i > 0 && b[i - 1].mur === q.mur) return;
      cles.push(loc(q.p, 0), loc(q.p, q.h));
    }));
    // textes affichés au survol
    const f = (v, d = 2) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
    const NOMS = { facade: 'Façade sur rue', cour: 'Façade sur cour', mitoyen: 'Mitoyen', coupe: 'Coupe' };
    const pre = avecNom ? bat.nom + ' · ' : '';
    const info = k => {
      if (k === cleBrisis || k === cleTerrasson) {
        const p = mansart.pans[k === cleBrisis ? 0 : 1];
        return { titre: pre + (k === cleBrisis ? 'Brisis (partie raide du toit)' : 'Terrasson (haut du toit)') + ' · pente ' + Math.round(p.pente) + '°',
          ligne: f(p.reelle, 1) + ' m² réels (' + f(p.sol, 1) + ' m² au sol)' };
      }
      if (k === cleTerrasse || k === cleToit) return { titre: pre + (k === cleTerrasse ? 'Toiture-terrasse' : 'Toiture'), ligne: r.surfToiture ? f(r.surfToiture, 1) + ' m²' : '' };
      if (k.lettre) return { titre: pre + 'Pan ' + k.lettre + ' · ' + (k.orientation ? k.orientation.quatre : 'plat') + ' · pente ' + Math.round(k.pente) + '°', ligne: f(k.reelle, 1) + ' m² réels (' + f(k.sol, 1) + ' m² au sol)' };
      return { titre: pre + 'Mur ' + k.numero + ' · ' + NOMS[k.type] + ' · ' + k.orientation.quatre,
        ligne: f(k.longueur) + ' m' + (k.surfFacade != null && k.type !== 'coupe' ? ' · ' + f(k.surfFacade, 1) + ' m²' : '') + (k.surfMitoyen > 0.05 ? ' (+ ' + f(k.surfMitoyen, 1) + ' m² mitoyen)' : '') };
    };
    const couleurSurvol = k => k.numero != null ? new THREE.Color(COULEURS[k.type]).lerp(new THREE.Color(0xffffff), 0.3) : new THREE.Color(0xf5a524);
    meshToit.userData.info = meshMurs.userData.info = info;
    meshToit.userData.couleur = meshMurs.userData.couleur = couleurSurvol;
    return { groupe, survolables: [meshToit, meshMurs], hMax: hT || (r.toit ? r.toit.max : hRepli), cles, toit: hT ? 'terrasse' : mansart ? 'mansart' : enPlans ? 'plans' : pansT.length ? 'brut' : null };
  }

  /* Sol en photo aérienne IGN sur le rectangle (Lambert 93). */
  function construireSol(x1, y1, x2, y2, ox, oy) {
    /* ----- Sol : photo aérienne IGN ----- */
    const solMat = new THREE.MeshBasicMaterial({ color: 0xd6dbe1 });
    const SEG = 16;
    const geoSol = new THREE.PlaneGeometry(x2 - x1, y2 - y1, SEG, SEG);
    const sol = new THREE.Mesh(geoSol, solMat);
    sol.rotation.x = -Math.PI / 2;
    const cxs = (x1 + x2) / 2, cys = (y1 + y2) / 2;
    sol.position.set(cxs - ox, -0.02, -(cys - oy));
    textureSol(x1, y1, x2, y2).then(t => {
      if (!t) return;
      const pos = geoSol.attributes.position, uv = geoSol.attributes.uv;
      for (let k = 0; k < pos.count; k++) {
        const w = GEO.versWGS(cxs + pos.getX(k), cys + pos.getY(k));
        const [u, v] = t.uv(w[0], w[1]);
        uv.setXY(k, u, v);
      }
      uv.needsUpdate = true;
      solMat.map = t.texture; solMat.color.set(0xffffff); solMat.needsUpdate = true;
    }).catch(() => { /* sol gris */ });

    return sol;
  }

  /* Bâtiments alentour (IGN BD TOPO) en volumes gris à leur hauteur BD TOPO : contexte seulement. */
  async function construireVoisins(grp, x1, y1, x2, y2, nos, ox, oy) {
    // mêmes sources que le bâtiment relevé : contours du cadastre (tracés aux murs) et hauteurs du LiDAR HD,
    // pour que voisins et bâtiment soient à la même échelle ; BD TOPO seulement en secours
    const [cad, gV, bdt] = await Promise.all([
      GEO.batimentsCadastre(x1, y1, x2, y2, 3000).catch(() => []),
      GEO.hauteurs(Math.floor(x1), Math.floor(y1), Math.ceil(x2), Math.ceil(y2)).catch(() => null),
      GEO.batiments(x1, y1, x2, y2).catch(() => [])
    ]);
    const feats = cad.length ? cad : bdt;
    const hauteurLidar = ext => { // médiane du toit mesuré, à 0,5 m à l'intérieur du contour
      if (!gV) return null;
      const xs = ext.map(p => p[0]), ys = ext.map(p => p[1]), v = [];
      for (let x = Math.min(...xs) + 0.25; x < Math.max(...xs); x += 0.5) for (let y = Math.min(...ys) + 0.25; y < Math.max(...ys); y += 0.5) {
        if (!M.dansPolygone([x, y], [ext]) || ext.some((p, i) => M.distSegment([x, y], p, ext[(i + 1) % ext.length]) < 0.5)) continue;
        const z = M.hauteurEn(gV, x, y); if (!Number.isNaN(z) && z > 1) v.push(z);
      }
      if (v.length < 6) return null;
      v.sort((a, b) => a - b); return v[Math.floor(v.length / 2)];
    };
    const hauteurBdt = c => {
      for (const f of bdt) for (const pc of (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates))
        if (M.dansPolygone(c, [pc[0].map(q => [q[0], q[1]])])) return +f.properties.hauteur || null;
      return null;
    };
    const loc = (p, h) => new THREE.Vector3(p[0] - ox, h, -(p[1] - oy));
    const pos = [], traits = [];
    const recouvre = (ext, nos) => { // part de l'emprise du voisin située dans nos bâtiments (échantillonnage)
      const xs = ext.map(p => p[0]), ys = ext.map(p => p[1]), ax = Math.min(...xs), bx = Math.max(...xs), ay = Math.min(...ys), by = Math.max(...ys);
      let n = 0, k = 0;
      for (let i = 0.5; i < 12; i++) for (let j = 0.5; j < 12; j++) {
        const p = [ax + (bx - ax) * i / 12, ay + (by - ay) * j / 12];
        if (!M.dansPolygone(p, [ext])) continue;
        n++; if (nos.some(rs => M.dansPolygone(p, rs))) k++;
      }
      return n ? k / n : 0;
    };
    const centre = r => { let a = 0, cx = 0, cy = 0; r.forEach((p, i) => { const q = r[(i + 1) % r.length], c = p[0] * q[1] - q[0] * p[1]; a += c; cx += (p[0] + q[0]) * c; cy += (p[1] + q[1]) * c; }); return a ? [cx / (3 * a), cy / (3 * a)] : r[0]; };
    for (const f of feats) {
      const pcs = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      for (const pc of pcs) {
        const ext = pc[0].map(q => [q[0], q[1]]); if (ext.length > 3) ext.pop();
        if (ext.length < 3) continue;
        // déjà relevé ? (son centre dans un de nos bâtiments, ou l'inverse)
        // gardé dès qu'un bout du bâtiment entre dans le cadre (un grand voisin collé a souvent son centre dehors)
        const dansCadre = p => p[0] >= x1 && p[0] <= x2 && p[1] >= y1 && p[1] <= y2;
        if (!ext.some(dansCadre) && !dansCadre(centre(ext))) continue;
        // déjà relevé ? écarté seulement s'il recouvre en grande partie un de nos bâtiments
        if (recouvre(ext, nos) > 0.4) continue;
        const H = hauteurLidar(ext) || hauteurBdt(centre(ext)) || +f.properties.hauteur || 3;
        // murs
        ext.forEach((p, i) => {
          const q = ext[(i + 1) % ext.length], a0 = loc(p, 0), a1 = loc(p, H), b0 = loc(q, 0), b1 = loc(q, H);
          pos.push(a0.x, a0.y, a0.z, b0.x, b0.y, b0.z, b1.x, b1.y, b1.z, a0.x, a0.y, a0.z, b1.x, b1.y, b1.z, a1.x, a1.y, a1.z);
          traits.push(a1.x, a1.y, a1.z, b1.x, b1.y, b1.z, a0.x, a0.y, a0.z, a1.x, a1.y, a1.z);
        });
        // toit plat (triangulation de l'emprise)
        const del = d3.Delaunay.from(ext);
        for (let i = 0; i < del.triangles.length; i += 3) {
          const t = [del.triangles[i], del.triangles[i + 1], del.triangles[i + 2]].map(k => ext[k]);
          if (!M.dansPolygone([(t[0][0] + t[1][0] + t[2][0]) / 3, (t[0][1] + t[1][1] + t[2][1]) / 3], [ext])) continue;
          t.forEach(p => { const v = loc(p, H); pos.push(v.x, v.y, v.z); });
        }
      }
    }
    if (!pos.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    grp.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x9aa3ad, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: true })));
    const gl = new THREE.BufferGeometry();
    gl.setAttribute('position', new THREE.Float32BufferAttribute(traits, 3));
    grp.add(new THREE.LineSegments(gl, new THREE.LineBasicMaterial({ color: 0x4b525c })));
  }

  async function ouvrir(o) {
    const { COULEURS, conteneur, onMesure } = o;
    const items = o.items || [{ bat: o.bat, r: o.r, grille: o.grille, hspm: o.hspm, niveaux: o.niveaux, mesures: o.mesures }];
    const mesures = items.flatMap(it => it.mesures || []);
    await charger();
    fermer();
    const largeur = conteneur.clientWidth, hauteur = conteneur.clientHeight;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(largeur, hauteur);
    renderer.setClearColor(0x000000, 0); // fond dégradé gris clair (CSS), comme Autodesk Viewer
    conteneur.appendChild(renderer.domElement);

    const sc = new THREE.Scene();
    sc.add(new THREE.AmbientLight(0xffffff, 0.62));
    const soleil = new THREE.DirectionalLight(0xffffff, 0.55);
    soleil.position.set(-0.6, 1, 0.4);
    sc.add(soleil);

    // origine commune : centre de l'ensemble des bâtiments
    let X1 = Infinity, Y1 = Infinity, X2 = -Infinity, Y2 = -Infinity;
    items.forEach(it => it.r.anneaux[0].sommets.forEach(p => { X1 = Math.min(X1, p[0]); X2 = Math.max(X2, p[0]); Y1 = Math.min(Y1, p[1]); Y2 = Math.max(Y2, p[1]); }));
    const ox = (X1 + X2) / 2, oy = (Y1 + Y2) / 2, taille = Math.max(X2 - X1, Y2 - Y1);
    let hMax = 0;
    const cles = [], cibles = [], survolables = [];
    for (const it of items) {
      const c = construire(it.bat, it.r, it.grille, COULEURS, it.hspm, it.niveaux, ox, oy, items.length > 1);
      sc.add(c.groupe); cles.push(...c.cles); hMax = Math.max(hMax, c.hMax); it.toit = c.toit;
      c.groupe.children.forEach(m => { if (m.isMesh) cibles.push(m); });
      survolables.push(...c.survolables);
    }
    const note = document.querySelector('#vue3d .aide3d');
    if (note) {
      const bruts = items.filter(it => it.toit === 'brut');
      note.textContent = bruts.length
        ? (items.length > 1 ? bruts.map(it => it.bat.nom).join(', ') + ' : ' : '') + 'toit trop complexe, affiché tel que relevé par le LiDAR'
        : 'Survolez un mur ou un pan de toit pour voir ses mesures';
    }
    const marge = Math.max(15, taille * 0.6);
    const sol = construireSol(X1 - marge, Y1 - marge, X2 + marge, Y2 + marge, ox, oy);
    sc.add(sol); cibles.push(sol);
    const grpVoisins = new THREE.Group(); grpVoisins.visible = o.voisins !== false; sc.add(grpVoisins);
    construireVoisins(grpVoisins, X1 - marge, Y1 - marge, X2 + marge, Y2 + marge, items.map(it => it.r.anneaux.map(a => a.sommets)), ox, oy).catch(e => console.warn('Voisins 3D :', e));

    const cam = new THREE.PerspectiveCamera(40, largeur / hauteur, 0.1, 5000);
    const d = Math.max(taille * 1.5, hMax * 1.8) + 10;
    cam.position.set(d * 0.45, d * 1.0, d * 0.55); // vue plongeante : on voit dans les cours
    const controles = new THREE.OrbitControls(cam, renderer.domElement);
    controles.target.set(0, hMax * 0.55, 0);
    controles.maxPolarAngle = Math.PI / 2 - 0.02;
    controles.enableDamping = true;
    controles.update();

    /* ----- Navigation façon Viewer : orbite / déplacer / cadrer, cube de navigation ----- */
    const depart = { pos: cam.position.clone(), cible: controles.target.clone() };
    let anim3 = null;
    const animer = (pos2, cible2) => {
      const p0 = cam.position.clone(), c0 = controles.target.clone(), t0 = performance.now();
      const r0 = p0.clone().sub(c0), r1 = pos2.clone().sub(cible2);
      anim3 = () => {
        const k = Math.min(1, (performance.now() - t0) / 450), e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        const c = c0.clone().lerp(cible2, e);
        const dir = r0.clone().normalize().lerp(r1.clone().normalize(), e).normalize();
        const L = r0.length() + (r1.length() - r0.length()) * e;
        controles.target.copy(c); cam.position.copy(c).add(dir.multiplyScalar(L));
        if (k >= 1) anim3 = null;
      };
    };
    const allerA = dir => { const c = controles.target.clone(); animer(c.clone().add(dir.clone().multiplyScalar(cam.position.distanceTo(c))), c); };
    const accueil = () => animer(depart.pos, depart.cible);
    const modeNav = m => {
      controles.mouseButtons = m === 'pan'
        ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
        : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      document.getElementById('n3d-orbite').classList.toggle('on', m !== 'pan');
      document.getElementById('n3d-pan').classList.toggle('on', m === 'pan');
    };
    modeNav('orbite');
    document.getElementById('n3d-orbite').onclick = () => modeNav('orbite');
    document.getElementById('n3d-pan').onclick = () => modeNav('pan');
    document.getElementById('n3d-cadrer').onclick = accueil;
    // cube : faces en CSS 3D, tournées comme la caméra (même calcul que le CSS3DRenderer de three.js)
    const cube = document.createElement('div'); cube.className = 'cube3d';
    cube.innerHTML = '<button class="cube-maison" title="Vue de départ"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 11 12 3l9 8M5 9.5V21h5v-6h4v6h5V9.5"/></svg></button>' +
      '<div class="cube-scene"><div class="cube-cam"></div></div>';
    const camEl = cube.querySelector('.cube-cam'), S = 28, o3 = new THREE.Object3D();
    [['Dessus', [0, S, 0], [-Math.PI / 2, 0, 0], [0, 1, 0.002]], ['Nord', [0, 0, -S], [0, Math.PI, 0], [0, 0.4, -1]],
     ['Sud', [0, 0, S], [0, 0, 0], [0, 0.4, 1]], ['Est', [S, 0, 0], [0, Math.PI / 2, 0], [1, 0.4, 0]],
     ['Ouest', [-S, 0, 0], [0, -Math.PI / 2, 0], [-1, 0.4, 0]], ['Dessous', [0, -S, 0], [Math.PI / 2, 0, 0], null]].forEach(([nom, p, rr, dir]) => {
      o3.position.set(...p); o3.rotation.set(...rr); o3.updateMatrix();
      const e = o3.matrix.elements;
      const f = document.createElement('div'); f.className = 'cube-face'; f.textContent = nom;
      f.style.transform = 'translate(-50%, -50%) matrix3d(' + [e[0], e[1], e[2], e[3], -e[4], -e[5], -e[6], -e[7], e[8], e[9], e[10], e[11], e[12], e[13], e[14], e[15]].join(',') + ')';
      if (dir) f.onclick = () => allerA(new THREE.Vector3(...dir).normalize());
      camEl.appendChild(f);
    });
    cube.querySelector('.cube-maison').onclick = accueil;
    conteneur.appendChild(cube);
    // panneau Inclinaison / Orientation (nord = -Z, est = +X ; inclinaison 0 = vue du dessus)
    const lireCam = () => {
      const v = cam.position.clone().sub(controles.target), L = v.length() || 1;
      return { orientation: (Math.atan2(-v.x, v.z) * 180 / Math.PI + 360) % 360, inclinaison: Math.acos(Math.max(-1, Math.min(1, v.y / L))) * 180 / Math.PI };
    };
    const panneauOrient = ORIENTATION.creer({
      conteneur, inclinaisonMax: 88, lire: lireCam,
      ecrire: (a, i) => {
        anim3 = null;
        const v = cam.position.clone().sub(controles.target), L = v.length();
        const t = Math.max(0.5, Math.min(88, i)) * Math.PI / 180, h = a * Math.PI / 180;
        cam.position.copy(controles.target).add(new THREE.Vector3(-L * Math.sin(t) * Math.sin(h), L * Math.cos(t), L * Math.sin(t) * Math.cos(h)));
        controles.update();
      },
      retablir: () => { const c = controles.target.clone(); animer(c.clone().add(new THREE.Vector3(0, 1, 0.002).normalize().multiplyScalar(cam.position.distanceTo(c))), c); }
    });
    document.getElementById('n3d-orient').onclick = () => panneauOrient.basculer();
    controles.addEventListener('change', () => panneauOrient.maj());
    const majCube = () => {
      const e = cam.matrixWorldInverse.elements;
      camEl.style.transform = 'matrix3d(' + [e[0], -e[1], e[2], 0, e[4], -e[5], e[6], 0, e[8], -e[9], e[10], 0, 0, 0, 0, 1].join(',') + ') translate(40px, 40px)';
    };

    /* ----- Mesure manuelle en 3D ----- */
    const calque = new THREE.Group(); calque.renderOrder = 20; sc.add(calque);
    const etiquettes = []; // { el, pos: Vector3 }
    const versL93 = v => [+(v.x + ox).toFixed(3), +(-v.z + oy).toFixed(3), +v.y.toFixed(3)];
    const depuisL93 = p => new THREE.Vector3(p[0] - ox, p[2], -(p[1] - oy));
    const fmt = (v, d = 2) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
    const ajouterEtiquette = (pos, texte, classe, cible) => {
      const el = document.createElement('div');
      el.className = 'm3d-txt ' + (classe || ''); el.textContent = texte;
      conteneur.appendChild(el);
      etiquettes.push({ el, pos: pos.clone(), cible: cible || calque });
    };
    const viderEtiquettes = cible => {
      for (let i = etiquettes.length - 1; i >= 0; i--) if (etiquettes[i].cible === cible) { etiquettes[i].el.remove(); etiquettes.splice(i, 1); }
    };
    const matLigne = c => new THREE.LineBasicMaterial({ color: c, depthTest: false, transparent: true });
    const dessinerPoly = (grp, pts, ferme, coul) => {
      if (pts.length >= 2) {
        const arr = ferme ? pts.concat([pts[0]]) : pts;
        const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(arr), matLigne(coul));
        l.renderOrder = 20; grp.add(l);
      }
      const g = new THREE.BufferGeometry().setFromPoints(pts);
      const pt = new THREE.Points(g, new THREE.PointsMaterial({ color: coul, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }));
      pt.renderOrder = 21; grp.add(pt);
    };
    const aire3D = pts => { // formule de Newell : polygone plan quelconque dans l'espace
      const n = new THREE.Vector3();
      pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; n.x += (p.y - q.y) * (p.z + q.z); n.y += (p.z - q.z) * (p.x + q.x); n.z += (p.x - q.x) * (p.y + q.y); });
      const a = n.length() / 2; n.normalize();
      const ecart = Math.max(...pts.map(p => Math.abs(n.dot(p.clone().sub(pts[0])))));
      return { a, n, ecart };
    };
    // mesures 3D déjà enregistrées, en vert
    const calqueSauve = new THREE.Group(); sc.add(calqueSauve);
    (mesures || []).forEach(m => {
      const pts = m.points.map(depuisL93);
      dessinerPoly(calqueSauve, pts, m.type === 'surface', 0xa3e635);
      const c = pts.reduce((t, p) => t.add(p), new THREE.Vector3()).multiplyScalar(1 / pts.length);
      ajouterEtiquette(m.type === 'surface' ? c : pts[pts.length - 1], m.nom + ' : ' + (m.type === 'surface' ? fmt(m.valeur) + ' m²' : fmt(m.valeur) + ' m'), 'sauve', calqueSauve);
    });

    let mode = null, pts = [], survol = null;
    const ray = new THREE.Raycaster(), souris = new THREE.Vector2();
    const ecranDe = v => { const p = v.clone().project(cam); return { x: (p.x + 1) / 2 * renderer.domElement.clientWidth, y: (1 - p.y) / 2 * renderer.domElement.clientHeight, z: p.z }; };
    function viser(ev) {
      const rect = renderer.domElement.getBoundingClientRect();
      const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
      // accroche : premier point (fermer la surface), angles des murs, puis sommet du triangle visé
      if (mode === 'surface' && pts.length >= 3) { const e = ecranDe(pts[0]); if (Math.hypot(e.x - x, e.y - y) < 12) return { p: pts[0], type: 'premier' }; }
      let best = null;
      for (const c of cles) { const e = ecranDe(c); const d = Math.hypot(e.x - x, e.y - y); if (e.z < 1 && d < 18 && (!best || d < best.d)) best = { p: c, d, type: 'angle' }; }
      souris.set(x / rect.width * 2 - 1, -(y / rect.height) * 2 + 1);
      ray.setFromCamera(souris, cam);
      const hit = ray.intersectObjects(cibles, false)[0];
      if (best && (!hit || best.p.distanceTo(cam.position) < hit.distance + 1.5)) return best;
      if (!hit) return null;
      if (hit.face) {
        const pos = hit.object.geometry.attributes.position;
        for (const k of [hit.face.a, hit.face.b, hit.face.c]) {
          const v = new THREE.Vector3().fromBufferAttribute(pos, k).applyMatrix4(hit.object.matrixWorld), e = ecranDe(v);
          if (Math.hypot(e.x - x, e.y - y) < 7) return { p: v, type: 'sommet' };
        }
      }
      return { p: hit.point.clone(), type: null };
    }
    const resultat = $r => { const el = document.getElementById('m3d-res'); if (el) el.textContent = $r; };
    function redessiner() {
      calque.clear(); viderEtiquettes(calque);
      const tous = survol ? pts.concat([survol.p]) : pts.slice();
      if (!mode) return;
      dessinerPoly(calque, tous, mode === 'surface' && tous.length >= 3, 0x3fa7ff);
      if (survol && survol.type) dessinerPoly(calque, [survol.p], false, 0xfacc15);
      if (mode === 'distance' && tous.length === 2) {
        const [a, b] = tous, d = a.distanceTo(b), dv = Math.abs(b.y - a.y), dh = Math.hypot(b.x - a.x, b.z - a.z);
        resultat('Distance ' + fmt(d) + ' m · horizontale ' + fmt(dh) + ' m · hauteur ' + fmt(dv) + ' m');
        ajouterEtiquette(a.clone().add(b).multiplyScalar(0.5), fmt(d) + ' m', 'seg');
      } else if (mode === 'surface' && tous.length >= 3) {
        const { a, ecart } = aire3D(tous);
        resultat('Surface ' + fmt(a) + ' m²' + (ecart > 0.3 ? ' · attention : points pas dans un même plan (écart ' + fmt(ecart, 1) + ' m) : retour arrière pour corriger' : ''));
      } else resultat(mode === 'distance' ? 'Cliquez le premier point' + (pts.length ? ', puis le second' : '') : 'Cliquez les angles, puis double-clic ou Entrée (' + pts.length + ' point' + (pts.length > 1 ? 's' : '') + ')');
    }
    const montrerSauve = m => {
      if (!m) return;
      const ps = m.points.map(depuisL93);
      dessinerPoly(calqueSauve, ps, m.type === 'surface', 0xa3e635);
      const c = ps.reduce((t, p) => t.add(p), new THREE.Vector3()).multiplyScalar(1 / ps.length);
      ajouterEtiquette(m.type === 'surface' ? c : ps[ps.length - 1], m.nom + ' : ' + (m.type === 'surface' ? fmt(m.valeur) + ' m²' : fmt(m.valeur) + ' m'), 'sauve', calqueSauve);
    };
    function terminer() {
      if (mode === 'distance' && pts.length === 2) {
        const [a, b] = pts;
        onMesure && montrerSauve(onMesure({ type: 'distance', vue: '3D', valeur: a.distanceTo(b), horizontale: Math.hypot(b.x - a.x, b.z - a.z), verticale: Math.abs(b.y - a.y), points: pts.map(versL93) }));
      } else if (mode === 'surface' && pts.length >= 3) {
        const { a, ecart } = aire3D(pts);
        onMesure && montrerSauve(onMesure({ type: 'surface', vue: '3D', valeur: a, ecartPlan: ecart, points: pts.map(versL93) }));
      }
      demarrer(null);
    }
    function demarrer(m) {
      mode = mode === m ? null : m; pts = []; survol = null;
      ['distance', 'surface'].forEach(k => { const b = document.getElementById('m3d-' + k); if (b) b.classList.toggle('on', mode === k); });
      renderer.domElement.style.cursor = mode ? 'crosshair' : '';
      if (!mode) resultat('');
      redessiner();
    }
    let bas = null;
    const el = renderer.domElement;
    el.addEventListener('pointerdown', e => { bas = { x: e.clientX, y: e.clientY }; });
    /* Survol (hors mesure) : le mur ou le pan sous la souris prend sa couleur et ses mesures s'affichent */
    const bulle = document.createElement('div'); bulle.className = 'bulle3d'; bulle.hidden = true; conteneur.appendChild(bulle);
    let allume = null; // { mesh, cle }
    const peindre = (mesh, cle, on) => {
      const col = mesh.geometry.attributes.color, base = mesh.userData.base, cs = mesh.userData.cles, c = on ? mesh.userData.couleur(cle) : null;
      for (let t = 0; t < cs.length; t++) {
        if (cs[t] !== cle) continue;
        for (let v = 0; v < 3; v++) { const i = (3 * t + v) * 3; if (on) { col.array[i] = c.r; col.array[i + 1] = c.g; col.array[i + 2] = c.b; } else { col.array[i] = base[i]; col.array[i + 1] = base[i + 1]; col.array[i + 2] = base[i + 2]; } }
      }
      col.needsUpdate = true;
    };
    const eteindre = () => { if (allume) peindre(allume.mesh, allume.cle, false); allume = null; bulle.hidden = true; };
    const survoler = e => {
      const rect = el.getBoundingClientRect();
      souris.set((e.clientX - rect.left) / rect.width * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(souris, cam);
      const hit = ray.intersectObjects(cibles, false)[0];
      const cle = hit && survolables.includes(hit.object) ? hit.object.userData.cles[hit.faceIndex] : null;
      if (!cle) { eteindre(); return; }
      if (!allume || allume.cle !== cle) { eteindre(); allume = { mesh: hit.object, cle }; peindre(hit.object, cle, true); }
      const t = hit.object.userData.info(cle);
      bulle.innerHTML = '<b></b><span></span>'; bulle.firstChild.textContent = t.titre; bulle.lastChild.textContent = t.ligne;
      bulle.hidden = false; bulle.style.left = (e.clientX - rect.left + 14) + 'px'; bulle.style.top = (e.clientY - rect.top + 14) + 'px';
    };
    el.addEventListener('pointermove', e => {
      if (mode && !e.buttons) { eteindre(); survol = viser(e); redessiner(); return; }
      if (!mode && !e.buttons) survoler(e); else eteindre();
    });
    el.addEventListener('pointerleave', eteindre);
    el.addEventListener('pointerup', e => {
      if (!mode || e.button !== 0 || !bas || Math.hypot(e.clientX - bas.x, e.clientY - bas.y) > 4) return;
      const v = viser(e); if (!v) return;
      if (v.type === 'premier') { terminer(); return; }
      if (pts.length && pts[pts.length - 1].distanceTo(v.p) < 0.01) return;
      pts.push(v.p);
      if (mode === 'distance' && pts.length === 2) { survol = null; redessiner(); terminer(); return; }
      redessiner();
    });
    el.addEventListener('dblclick', () => { if (mode === 'surface') terminer(); });
    const clavier = e => {
      if (!mode || (e.target.matches && e.target.matches('input'))) return;
      if (e.key === 'Escape') demarrer(null);
      else if (e.key === 'Enter') terminer();
      else if (e.key === 'Backspace') { e.preventDefault(); pts.pop(); redessiner(); }
    };
    document.addEventListener('keydown', clavier);
    const bd = document.getElementById('m3d-distance'), bs = document.getElementById('m3d-surface');
    if (bd) bd.onclick = () => demarrer('distance');
    if (bs) bs.onclick = () => demarrer('surface');

    let anim = 0;
    const majEtiquettes = () => {
      for (const t of etiquettes) {
        const e = ecranDe(t.pos);
        t.el.style.display = e.z > 1 ? 'none' : '';
        t.el.style.left = e.x + 'px'; t.el.style.top = e.y + 'px';
      }
    };
    const boucle = () => { anim = requestAnimationFrame(boucle); if (anim3) anim3(); controles.update(); renderer.render(sc, cam); majEtiquettes(); majCube(); };
    boucle();
    const redim = () => {
      const w = conteneur.clientWidth, h = conteneur.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix();
    };
    window.addEventListener('resize', redim);
    scene = { renderer, redim, sc, grpVoisins, arreter: () => { cancelAnimationFrame(anim); document.removeEventListener('keydown', clavier); etiquettes.forEach(t => t.el.remove()); cube.remove(); panneauOrient.el.remove(); bulle.remove(); resultat(''); } };
  }

  function fermer() {
    if (!scene) return;
    scene.arreter();
    window.removeEventListener('resize', scene.redim);
    scene.sc.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } });
    scene.renderer.dispose();
    scene.renderer.domElement.remove();
    scene = null;
  }

  const voisins = on => { if (scene && scene.grpVoisins) scene.grpVoisins.visible = on; };
  return { ouvrir, fermer, voisins };
})();
