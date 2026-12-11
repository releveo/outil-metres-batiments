/* Interface : carte, lecture du bâtiment du cadastre au clic, panneau des résultats.
   Les longueurs de façades viennent du dessin du cadastre (tracé aux murs).
   Le LiDAR HD est réservé à la future partie 3D. */
(() => {
  const M = MESURE;
  const $ = s => document.querySelector(s);
  const nb = (v, d = 2) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
  const CLE = 'metres-batiments:v2';
  M.REG.distMitoyen = 0.3; // bâtiments du cadastre collés : bords communs

  const TYPES = { facade: 'Façade sur rue', cour: 'Façade sur cour', mitoyen: 'Mitoyen', coupe: 'Coupe' };
  // couleurs simples façon DPE : bleu = mur extérieur (foncé sur rue, clair sur cour), gris = mitoyen, rouge = coupe
  const COULEURS = { facade: '#1d4ed8', cour: '#38bdf8', mitoyen: '#8a94a3', coupe: '#dc2626' };
  const COULEURS_PRO = { facade: '#5b9bff', cour: '#7dd3fc', mitoyen: '#9aa4b2', coupe: '#f87171' }; // plus clairs sur le fond sombre
  const SURVOL = '#f59e0b';
  const TIRET = t => t === 'mitoyen' || t === 'coupe';
  const COULEURS_PANS = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#84cc16', '#6366f1', '#f97316', '#0ea5e9', '#d946ef'];
  const lettre = i => i < 26 ? String.fromCharCode(65 + i) : 'P' + (i + 1);

  /* ---------- État ---------- */
  let batiments = [];
  let selection = null;
  let multi = new Set(); // bâtiments sélectionnés ensemble (Maj + clic)
  try { batiments = JSON.parse(localStorage.getItem(CLE) || '[]'); } catch (e) { batiments = []; }
  try { localStorage.removeItem('metres-batiments:v1'); } catch (e) { /* rien */ }
  /* Les grilles LiDAR (lourdes) vont dans IndexedDB ; la liste des bâtiments dans localStorage. */
  const IDB = (() => {
    let dbp = null;
    const ouvrir = () => dbp || (dbp = new Promise((ok, ko) => {
      const r = indexedDB.open('metres-batiments', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('grilles');
      r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
    }));
    const tx = async (mode, f) => {
      const db = await ouvrir();
      return new Promise((ok, ko) => {
        const t = db.transaction('grilles', mode), req = f(t.objectStore('grilles'));
        t.oncomplete = () => ok(req && req.result); t.onerror = () => ko(t.error); t.onabort = () => ko(t.error);
      });
    };
    return {
      lire: k => tx('readonly', st => st.get(k)),
      ecrire: (k, v) => tx('readwrite', st => st.put(v, k)),
      effacer: k => tx('readwrite', st => st.delete(k)),
      cles: () => tx('readonly', st => st.getAllKeys()),
      vider: () => tx('readwrite', st => st.clear())
    };
  })();
  const grillesMem = new Map(); // clé de grille -> grille
  const cleGrille = b => b.cleGrille || b.id;
  let alerteStockage = false;
  const sauver = () => {
    try {
      localStorage.setItem(CLE, JSON.stringify(batiments, (k, v) => (k === 'mnh' || k === 'grilleMem') ? undefined : v));
      alerteStockage = false;
    } catch (e) {
      if (!alerteStockage) message('Enregistrement impossible : la mémoire du navigateur est pleine. Exportez en Excel puis supprimez des bâtiments.', 'erreur');
      alerteStockage = true;
    }
  };
  /* Supprime d'IndexedDB les grilles dont plus aucun bâtiment (ni bâtiment d'origine d'une coupe) ne se sert. */
  async function nettoyerGrilles() {
    try {
      const utiles = new Set();
      const garder = b => { for (; b; b = b.origine) { utiles.add(cleGrille(b)); (b.fusionDe || []).forEach(garder); } };
      batiments.forEach(garder);
      for (const k of await IDB.cles()) if (!utiles.has(k)) { await IDB.effacer(k); grillesMem.delete(k); }
    } catch (e) { /* rien */ }
  }

  /* ---------- Carte ---------- */
  const wmts = (couche, format, extra, style) => L.tileLayer(
    'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=' + couche +
    '&STYLE=' + encodeURIComponent(style || 'normal') + '&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=' + format,
    Object.assign({ maxZoom: 22, maxNativeZoom: 19, attribution: '© IGN Géoplateforme' }, extra));

  const VIDE = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  // photo IGN habituelle (20 cm) + très haute résolution (≈ 7 cm) par-dessus là où elle existe
  // écran haute définition (Mac) : tuiles du niveau suivant affichées en demi-taille, deux fois plus nettes
  const R = L.Browser.retina;
  const photo = L.layerGroup([
    wmts('ORTHOIMAGERY.ORTHOPHOTOS', 'image/jpeg', { detectRetina: true, maxNativeZoom: R ? 18 : 19, maxZoom: R ? 23 : 22 }),
    wmts('THR.ORTHOIMAGERY.ORTHOPHOTOS', 'image/jpeg', { detectRetina: true, minZoom: 16, maxNativeZoom: R ? 20 : 21, maxZoom: R ? 23 : 22, errorTileUrl: VIDE })
  ]);
  // plan IGN pour se repérer de loin ; le cadastre prend le relais en zoomant
  const planLoin = wmts('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'image/png', { maxZoom: 16 });
  // cadastre : style IGN « Parcellaire Express » sur la photo, style « PCI vecteur » (comme cartes.gouv.fr) sur le plan
  // sur la photo : limites de parcelles et bâtiments du cadastre redessinés en orange, sans les numéros
  // (un seul chargement par déplacement de la carte, à partir du zoom 17)
  const cadPhoto = L.layerGroup();
  let cadZone = null, cadMinuteur = null, cadJeton = 0;
  const chargerCadPhoto = async () => {
    if (!carte.hasLayer(cadPhoto)) return;
    if (carte.getZoom() < 17) { cadPhoto.clearLayers(); cadZone = null; return; }
    const bb = carte.getBounds().pad(0.15);
    const a = GEO.versL93(bb.getWest(), bb.getSouth()), b = GEO.versL93(bb.getEast(), bb.getNorth());
    const z = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    const v = carte.getBounds(), va = GEO.versL93(v.getWest(), v.getSouth()), vb = GEO.versL93(v.getEast(), v.getNorth());
    if (cadZone && va[0] >= cadZone[0] && va[1] >= cadZone[1] && vb[0] <= cadZone[2] && vb[1] <= cadZone[3]) return; // déjà chargé
    const jeton = ++cadJeton;
    try {
      const [P, B] = await Promise.all([GEO.parcellesZone(...z), GEO.batimentsCadastre(...z, 5000)]);
      if (jeton !== cadJeton || !carte.hasLayer(cadPhoto)) return;
      const ll = f => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates)
        .map(pc => pc.map(r => r.map(q => { const w = GEO.versWGS(q[0], q[1]); return [w[1], w[0]]; })));
      const rendu = cadRendu;
      cadPhoto.clearLayers();
      cadPhoto.addLayer(L.polygon(B.map(ll), { renderer: rendu, interactive: false, color: '#ff8c00', weight: 1.2, opacity: 0.95, fillColor: '#ff8c00', fillOpacity: 0.16 }));
      cadPhoto.addLayer(L.polygon(P.map(ll), { renderer: rendu, interactive: false, color: '#ffaa28', weight: 1.6, opacity: 0.95, fill: false }));
      cadZone = z;
    } catch (e) { console.warn('Cadastre photo :', e.message); }
  };
  const planifierCadPhoto = () => { clearTimeout(cadMinuteur); cadMinuteur = setTimeout(chargerCadPhoto, 350); };
  cadPhoto.on('add', () => { cadZone = null; planifierCadPhoto(); });
  cadPhoto.on('remove', () => { cadJeton++; cadPhoto.clearLayers(); cadZone = null; });
  // plan cadastral redessiné par l'IGN à chaque zoom (service WMS vecteur) : traits et numéros nets même de très près
  const cadPlan = L.tileLayer.wms('https://data.geopf.fr/wms-v/ows', { layers: 'CADASTRALPARCELS.PCI_VECTEUR', format: 'image/png', transparent: true,
    version: '1.3.0', tileSize: 512, minZoom: 15, maxZoom: 22, pane: 'cadastre', attribution: '© IGN Géoplateforme' });

  // carte orientable comme Google Earth : Maj + glisser ou Maj + molette pour tourner, boussole pour revenir au nord
  const carte = L.map('carte', { maxZoom: 22, rotate: true, bearing: 0, touchRotate: true, shiftKeyRotate: true, pitchDrag: false, touchPitch: false, boxZoom: false,
    rotateControl: false }).setView([46.6, 2.4], 6);
  (() => {
    const zone = carte.getContainer();
    let rot = null;
    const angle = e => { const r = zone.getBoundingClientRect(); return Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2) * 180 / Math.PI; };
    zone.addEventListener('mousedown', e => {
      if (!e.shiftKey || e.button !== 0 || !carte.setBearing) return;
      rot = { a0: angle(e), b0: carte.getBearing(), x: e.clientX, y: e.clientY, bouge: false };
      carte.dragging.disable();
    }, true);
    document.addEventListener('mousemove', e => {
      if (!rot) return;
      if (Math.hypot(e.clientX - rot.x, e.clientY - rot.y) > 4) rot.bouge = true;
      if (rot.bouge) carte.setBearing(rot.b0 + angle(e) - rot.a0);
    });
    document.addEventListener('mouseup', () => {
      if (!rot) return;
      if (rot.bouge) { carte._rotationRecente = Date.now(); } // le clic qui suit n'est pas une sélection
      rot = null; carte.dragging.enable();
    });
    // boussole : montre toujours le nord ; un clic remet le nord en haut
    const Boussole = L.Control.extend({
      options: { position: 'topright' },
      onAdd() {
        const d = L.DomUtil.create('button', 'boussole');
        d.type = 'button';
        d.title = 'Boussole : la flèche rouge montre le nord. Cliquez pour régler l’orientation et l’inclinaison. Double-clic : nord en haut (touche N).';
        d.setAttribute('aria-label', 'Boussole : orientation et inclinaison');
        d.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><g class="rose">' +
          '<circle cx="32" cy="32" r="29" class="fond"/>' +
          '<path d="M32 9 L38 32 L32 29 L26 32 Z" class="nord"/><path d="M32 55 L26 32 L32 35 L38 32 Z" class="sud"/>' +
          '<text x="32" y="8.5" class="n">N</text><text x="57" y="35" class="l">E</text><text x="32" y="61.5" class="l">S</text><text x="7" y="35" class="l">O</text>' +
          '</g></svg>';
        L.DomEvent.disableClickPropagation(d);
        L.DomEvent.on(d, 'click', () => panneauOrient.basculer());
        L.DomEvent.on(d, 'dblclick', e => { L.DomEvent.stop(e); if (carte.setBearing) { carte.setBearing(0); if (carte.setPitch) carte.setPitch(0); } panneauOrient.maj(); });
        return d;
      }
    });
    // panneau façon Google Earth (orientation = direction regardée, 0° = nord en haut)
    const panneauOrient = ORIENTATION.creer({
      conteneur: zone, inclinaisonMax: 60,
      lire: () => ({ orientation: 360 - (carte.getBearing ? carte.getBearing() : 0), inclinaison: carte.getPitch ? carte.getPitch() : 0 }),
      ecrire: (a, i) => { if (carte.setBearing) carte.setBearing((360 - a) % 360); if (carte.setPitch) carte.setPitch(i); },
      retablir: () => { if (carte.setBearing) carte.setBearing(0); if (carte.setPitch) carte.setPitch(0); }
    });
    const boussole = new Boussole().addTo(carte);
    const majBoussole = () => {
      // direction réelle du nord à l'écran (point situé au nord du centre)
      const c = carte.getCenter(), a = carte.latLngToContainerPoint(c), b = carte.latLngToContainerPoint([c.lat + 0.001, c.lng]);
      const ang = Math.atan2(b.x - a.x, a.y - b.y) * 180 / Math.PI;
      const rose = boussole.getContainer().querySelector('.rose');
      rose.setAttribute('transform', 'rotate(' + ang.toFixed(1) + ' 32 32)');
      // lettres toujours droites
      rose.querySelectorAll('text').forEach(t => t.setAttribute('transform', 'rotate(' + (-ang).toFixed(1) + ' ' + t.getAttribute('x') + ' ' + (t.getAttribute('y') - 3) + ')'));
      boussole.getContainer().classList.toggle('tournee', Math.abs(ang) > 0.5);
    };
    carte.on('rotate pitch move zoomend viewreset', () => { majBoussole(); panneauOrient.maj(); }); majBoussole();
    // touches : R tourne de 15° (Maj + R dans l'autre sens), N remet le nord en haut
    document.addEventListener('keydown', e => {
      if (!carte.setBearing || e.metaKey || e.ctrlKey || (e.target.matches && e.target.matches('input, textarea, select')) || !$('#vue3d').hidden) return;
      if (e.key === 'r' || e.key === 'R') carte.setBearing(carte.getBearing() + (e.shiftKey ? -15 : 15));
      else if (e.key === 'n' || e.key === 'N') { carte.setBearing(0); if (carte.setPitch) carte.setPitch(0); }
    });
  })();
  carte.createPane('cadastre', carte.getPane('rotatePane') || undefined); carte.getPane('cadastre').style.zIndex = 250; // tourne avec la carte
  const cadRendu = L.canvas({ pane: 'cadastre', padding: 0.3 });
  carte.on('moveend', planifierCadPhoto);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(carte);
  $('#cal-cotes').onchange = () => dessiner();
  // coordonnées Lambert 93 sous la souris et échelle
  carte.on('mousemove', e => {
    const p = GEO.versL93(e.latlng.lng, e.latlng.lat);
    $('#coord').textContent = 'X ' + nb(p[0], 2) + '   Y ' + nb(p[1], 2);
  });
  const majEchelle = () => {
    const mpp = 40075016.686 * Math.cos(carte.getCenter().lat * Math.PI / 180) / (256 * 2 ** carte.getZoom());
    const e = mpp * 96 / 0.0254, pas = 10 ** Math.floor(Math.log10(e)) / 2;
    $('#echelle').textContent = '1:' + Math.round(Math.round(e / pas) * pas).toLocaleString('fr-FR');
  };
  carte.on('zoomend moveend', majEchelle);

  /* Fond de plan : « Plan IGN » (plan cadastral clair, par défaut), « Photo » (vue aérienne + parcelles),
     « Pro » (DAO : fond sombre quadrillé, plan et parcelles en traits gris, sans photo). */
  const MODES = ['plan', 'photo', 'pro'];
  let modeCarte = localStorage.getItem('metres-mode');
  if (!MODES.includes(modeCarte)) modeCarte = 'plan'; // anciennes valeurs (« ign ») : plan par défaut
  const cadastreDuMode = () => modeCarte === 'photo' ? cadPhoto : cadPlan;
  const appliquerMode = m => {
    modeCarte = m;
    [photo, planLoin, cadPhoto, cadPlan].forEach(c => { if (carte.hasLayer(c)) carte.removeLayer(c); });
    if (m === 'photo') photo.addTo(carte); else planLoin.addTo(carte);
    if ($('#cal-cadastre').checked) cadastreDuMode().addTo(carte);
    document.body.classList.toggle('clair', m !== 'pro');
    document.body.classList.toggle('sombre', m === 'pro');
    MODES.forEach(k => { document.body.classList.toggle('mode-' + k, k === m); $('#mode-' + k).classList.toggle('actif', k === m); });
  };
  $('#cal-cadastre').checked = true;
  $('#cal-cadastre').onchange = e => { const c = cadastreDuMode(); if (e.target.checked) c.addTo(carte); else carte.removeLayer(c); };
  appliquerMode(modeCarte);
  const changerMode = m => { localStorage.setItem('metres-mode', m); appliquerMode(m); dessiner(); };
  MODES.forEach(k => { $('#mode-' + k).onclick = () => changerMode(k); });

  /* Guide d'aide : bouton « ? », ouvert tout seul à la première visite */
  const ouvrirAide = () => { $('#aide').hidden = false; localStorage.setItem('metres-aide-vue', '1'); };
  const fermerAide = () => { $('#aide').hidden = true; };
  $('#btn-aide').onclick = ouvrirAide;
  $('#aide-fermer').onclick = fermerAide;
  $('#aide').onclick = e => { if (e.target.id === 'aide') fermerAide(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#aide').hidden) fermerAide(); });
  document.querySelectorAll('#aide-nav a').forEach(a => a.onclick = e => { e.preventDefault(); const c = $(a.getAttribute('href')); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  if (!localStorage.getItem('metres-aide-vue')) ouvrirAide();

  const calqueBat = L.layerGroup().addTo(carte);
  const calqueEtiq = L.layerGroup().addTo(carte);
  const calqueCoupe = L.layerGroup().addTo(carte);
  const calqueMesures = L.layerGroup().addTo(carte); // mesures enregistrées du bâtiment sélectionné
  const calqueMesure = L.layerGroup().addTo(carte);  // mesure en cours
  const versLatLng = p => { const g = GEO.versWGS(p[0], p[1]); return [g[1], g[0]]; };

  /* ---------- Calcul ---------- */
  const SEUIL_PETIT_MUR = 0.30; // m

  /* Rattache les murs de moins de SEUIL_PETIT_MUR à leurs voisins :
     coin net si les deux voisins se croisent franchement, sinon point milieu. */
  function rattacher(sommets, types) {
    const s = sommets.slice(), t = types.slice();
    for (;;) {
      const N = s.length;
      if (N <= 3) break;
      let i = -1, mini = SEUIL_PETIT_MUR;
      for (let k = 0; k < N; k++) {
        const l = M.len(M.sub(s[(k + 1) % N], s[k]));
        if (l < mini) { mini = l; i = k; }
      }
      if (i < 0) break;
      const a = s[(i - 1 + N) % N], b = s[i], c = s[(i + 1) % N], d = s[(i + 2) % N];
      const u = M.unit(M.sub(b, a)), v = M.unit(M.sub(d, c));
      const sin = Math.abs(u[0] * v[1] - u[1] * v[0]);
      let p = M.mul(M.add(b, c), 0.5);
      if (sin > Math.sin(20 * Math.PI / 180)) {
        const den = u[0] * v[1] - u[1] * v[0];
        const w = M.sub(c, b);
        const tt = (w[0] * v[1] - w[1] * v[0]) / den;
        const x = M.add(b, M.mul(u, tt));
        if (M.len(M.sub(x, b)) < 1 && M.len(M.sub(x, c)) < 1) p = x;
      }
      if (i === N - 1) { s.splice(i, 1); s[0] = p; } else { s.splice(i, 2, p); }
      t.splice(i, 1);
    }
    return { sommets: s, types: t };
  }

  /* ---------- Hauteurs LiDAR ---------- */
  const grilleDe = bat => grillesMem.get(cleGrille(bat)) || null;
  const racine = b => { while (b.origine) b = b.origine; return b; };

  /* Au démarrage : grilles depuis IndexedDB (et reprise des anciennes grilles stockées dans la liste). */
  async function chargerGrilles(liste = batiments) {
    const tous = [];
    const ajouter = b => { for (; b; b = b.origine) { tous.push(b); (b.fusionDe || []).forEach(ajouter); } };
    liste.forEach(ajouter);
    for (const b of tous) {
      const k = cleGrille(b);
      if (grillesMem.has(k)) continue;
      try {
        if (b.mnh) { const g = M.decompacter(b.mnh); grillesMem.set(k, g); await IDB.ecrire(k, g); delete b.mnh; continue; }
        const g = await IDB.lire(k);
        if (g) grillesMem.set(k, g);
      } catch (e) { if (b.mnh) { grillesMem.set(k, M.decompacter(b.mnh)); } }
    }
    sauver();
  }

  const enCours = new Set();
  /* Rue ou cour ? On part de chaque mur vers l'extérieur, comme un œil qui regarde devant la façade :
     - on sort de toute parcelle cadastrale (la rue appartient au domaine public, non cadastré) : façade sur rue ;
     - on bute sur un bâtiment, ou on reste dans des terrains privés : façade sur cour.
     Plusieurs regards par mur, vote à la majorité. Résultat enregistré : murs « sur rue » (segments). */
  const rueCourEnCours = new Set();
  async function reperRueCour(bat) {
    const rc = racine(bat);
    if (rc.cotesRue || rueCourEnCours.has(rc.id)) return;
    rueCourEnCours.add(rc.id);
    try {
      const ext = rc.anneaux[0].sommets, xs = ext.map(q => q[0]), ys = ext.map(q => q[1]);
      const PORTEE = 25, z = [Math.min(...xs) - PORTEE - 5, Math.min(...ys) - PORTEE - 5, Math.max(...xs) + PORTEE + 5, Math.max(...ys) + PORTEE + 5];
      const [P, B, R] = await Promise.all([GEO.parcellesZone(...z), GEO.batimentsCadastre(...z, 3000), GEO.routes(...z).catch(() => [])]);
      // axes des routes (une rue privée est une parcelle : seul son axe la trahit)
      const axes = [];
      R.forEach(f => (f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates)
        .forEach(l => l.forEach((q, i) => { if (i) axes.push([l[i - 1][0], l[i - 1][1], q[0], q[1]]); })));
      const coupe = (a, b, s) => { // le segment a-b croise-t-il l'axe s ?
        const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        const c = [s[0], s[1]], d = [s[2], s[3]];
        return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
      };
      const croiseRoute = (a, b) => axes.some(s => coupe(a, b, s));
      const prep = fs => fs.flatMap(f => polygones(f).map(pc => {
        const rs = en2D(pc), e = rs[0], bx = e.map(q => q[0]), by = e.map(q => q[1]);
        return { rs, x1: Math.min(...bx), x2: Math.max(...bx), y1: Math.min(...by), y2: Math.max(...by) };
      }));
      const parcs = prep(P), bats = prep(B).concat(prep([{ geometry: { type: 'Polygon', coordinates: rc.anneaux.map(a => a.sommets.concat([a.sommets[0]])) } }]));
      if (!parcs.length) return; // pas de cadastre ici : on garde le classement simple
      const dans = (L, p) => L.some(o => p[0] >= o.x1 && p[0] <= o.x2 && p[1] >= o.y1 && p[1] <= o.y2 && M.dansPolygone(p, o.rs));
      const regard = (p0, n) => {
        for (let d = 0.6; d <= PORTEE; d += 0.75) {
          const p = [p0[0] + n[0] * d, p0[1] + n[1] * d];
          if (dans(bats, p)) return croiseRoute(p0, p) ? 'public' : 'bati';
          if (!dans(parcs, p)) return 'public';
        }
        return croiseRoute(p0, [p0[0] + n[0] * PORTEE, p0[1] + n[1] * PORTEE]) ? 'public' : 'prive';
      };
      const rues = [];
      ext.forEach((a, i) => {
        const b = ext[(i + 1) % ext.length], L = M.len(M.sub(b, a)); if (L < 0.3) return;
        const u = M.unit(M.sub(b, a)), n = [u[1], -u[0]];
        // normale extérieure : vérifiée par un point juste devant le mur
        const mil = M.mul(M.add(a, b), 0.5), sens = M.dansPolygone(M.add(mil, M.mul(n, 0.2)), [ext]) ? -1 : 1;
        const nn = M.mul(n, sens), ts = L < 2 ? [0.5] : [0.15, 0.32, 0.5, 0.68, 0.85];
        const pub = ts.filter(t => regard(M.add(a, M.mul(M.sub(b, a), t)), nn) === 'public').length;
        if (pub / ts.length >= 0.4) rues.push([a.map(v => +v.toFixed(2)), b.map(v => +v.toFixed(2))]);
      });
      rc.cotesRue = rues;
      sauver(); toutAfficher();
    } catch (e) { console.warn('Repérage rue / cour :', e.message); }
    finally { rueCourEnCours.delete(rc.id); }
  }

  async function mesurerHauteurs(bat, pointIGN) {
    if (enCours.has(bat.id)) return;
    enCours.add(bat.id);
    delete bat.erreurLidar;
    try {
      const rc = racine(bat); // un morceau de coupe partage la grille du bâtiment entier
      const xs = rc.anneaux[0].sommets.map(q => q[0]), ys = rc.anneaux[0].sommets.map(q => q[1]);
      const x1 = Math.floor(Math.min(...xs) - 3), y1 = Math.floor(Math.min(...ys) - 3);
      const x2 = Math.ceil(Math.max(...xs) + 3), y2 = Math.ceil(Math.max(...ys) + 3);
      if (!pointIGN) { // un point sûrement dans le bâtiment : 1 m à l'intérieur du milieu du plus long mur
        const r0 = calculer(bat).anneaux[0].murs.slice().sort((a, b) => b.longueur - a.longueur)[0];
        pointIGN = M.sub(r0.milieu, r0.n);
      }
      let panne = null;
      const [g, bdt] = await Promise.all([
        GEO.hauteurs(x1, y1, x2, y2).catch(e => { panne = e; return null; }),
        GEO.batiments(pointIGN[0] - 1, pointIGN[1] - 1, pointIGN[0] + 1, pointIGN[1] + 1).catch(() => [])
      ]);
      for (const f of bdt) for (const pc of polygones(f)) if (M.dansPolygone(pointIGN, en2D(pc))) {
        bat.ign = { hauteur: f.properties.hauteur, etages: f.properties.nombre_d_etages };
      }
      if (panne) {
        // panne réseau : on ne conclut pas à l'absence de LiDAR, on proposera de réessayer
        Object.defineProperty(bat, 'erreurLidar', { value: panne.message || 'Serveur LiDAR injoignable', enumerable: false, configurable: true });
      } else if (!g || M.partDonnees(g) < 0.3) bat.lidar = 'absent';
      else {
        bat.lidar = 'ok';
        const k = cleGrille(bat);
        const freres = batiments.filter(b => b === bat || (racine(b).id === rc.id && !grilleDe(b)));
        for (const b of freres) {
          b.lidar = 'ok'; if (bat.ign) b.ign = bat.ign;
          if (!grillesMem.has(cleGrille(b))) { grillesMem.set(cleGrille(b), g); IDB.ecrire(cleGrille(b), g).catch(() => {}); }
        }
        grillesMem.set(k, g);
        IDB.ecrire(k, g).catch(() => { /* la grille sera relue au besoin */ });
      }
      sauver();
      if (batiments.includes(bat)) toutAfficher();
    } finally {
      enCours.delete(bat.id);
    }
  }

  const memo = new WeakMap();
  function calculer(bat) {
    const cle = (bat.rattacher ? 1 : 0) + '|' + (racine(bat).cotesRue ? racine(bat).cotesRue.length : '-') + '|' + (bat.lidar || '') + '|' + (grilleDe(bat) ? 1 : 0) + '|' + bat.hspm + '|' + bat.niveaux + '|' + JSON.stringify(bat.reglagesMurs || []);
    const m0 = memo.get(bat);
    if (m0 && m0.cle === cle) return m0.r;
    const r = calculerSansCache(bat);
    memo.set(bat, { cle, r });
    return r;
  }

  /* Réglages manuels d'un mur, retrouvés par la position de son milieu (à 30 cm près). */
  function reglageMur(bat, milieu) {
    return (bat.reglagesMurs || []).find(r => Math.hypot(r.x - milieu[0], r.y - milieu[1]) < 0.3) || null;
  }
  function changerReglageMur(bat, milieu, champs) {
    bat.reglagesMurs = bat.reglagesMurs || [];
    let r = reglageMur(bat, milieu);
    if (!r) { r = { x: +milieu[0].toFixed(2), y: +milieu[1].toFixed(2) }; bat.reglagesMurs.push(r); }
    Object.assign(r, champs);
    for (const k of Object.keys(r)) if (r[k] === undefined || r[k] === '' || (typeof r[k] === 'number' && Number.isNaN(r[k]))) delete r[k];
    if (Object.keys(r).length <= 2) bat.reglagesMurs = bat.reglagesMurs.filter(x => x !== r);
    memo.delete(bat);
  }
  const SEUIL_VOISIN_BAS = 0.5; // voisin plus bas que la moitié du mur : le mur est une façade

  function calculerSansCache(bat) {
    const g = grilleDe(bat);
    const niveauxBat = +bat.niveaux || (bat.ign && +bat.ign.etages) || 0;
    const saisie = +bat.hspm > 0 && niveauxBat > 0;
    let num = 0, aire = 0;
    // murs sur rue repérés (null tant que le repérage n'a pas tourné : classement simple du cadastre)
    const rues = racine(bat).cotesRue || null;
    const surRue = mil => rues.some(sg => M.distSegment(mil, sg[0], sg[1]) < 0.3);
    const coteDe = (an, i, mil) => {
      const t = an.types[i];
      if (t !== 'facade' || !rues || an.trou) return t;
      return surRue(mil) ? 'facade' : 'cour';
    };
    const anneaux = bat.anneaux.map(an0 => {
      aire += an0.trou ? -Math.abs(M.aireSignee(an0.sommets)) : Math.abs(M.aireSignee(an0.sommets));
      const an = bat.rattacher ? Object.assign({ trou: an0.trou }, rattacher(an0.sommets, an0.types)) : an0;
      const s = an.sommets, N = s.length;
      const murs = s.map((p, i) => {
        const q = s[(i + 1) % N];
        const u = M.unit(M.sub(q, p));
        const n = [u[1], -u[0]];
        const milieu = M.mul(M.add(p, q), 0.5);
        const longueur = M.len(M.sub(q, p));
        const typeCadastre = coteDe(an, i, milieu);
        const reg = reglageMur(bat, milieu) || {};
        const lidar = M.hauteurMur(g, p, q, n);
        // hauteur retenue : HSPM x niveaux saisis (mur puis bâtiment), sinon LiDAR
        const hspm = +reg.hspm || +bat.hspm || 0, niv = +reg.niveaux || niveauxBat;
        let H = null, sourceH = null;
        if (hspm > 0 && niv > 0 && (saisie || reg.hspm || reg.niveaux)) { H = hspm * niv; sourceH = 'saisie'; }
        else if (lidar) { H = lidar.surface / longueur; sourceH = 'lidar'; }
        // bâtiment collé : hauteur du voisin
        const hv = typeCadastre === 'mitoyen' ? M.hauteurVoisin(g, p, q, n) : null;
        let type = typeCadastre, auto = false;
        if (typeCadastre === 'mitoyen' && hv != null && H && hv < SEUIL_VOISIN_BAS * H) { type = rues && !surRue(milieu) ? 'cour' : 'facade'; auto = true; }
        const typeAuto = type;
        if (reg.type) { type = reg.type; auto = false; }
        let contact = 0;
        if (H && type !== 'coupe') {
          if (reg.type === 'mitoyen') contact = H;
          else if (reg.type) contact = 0;
          else if (typeCadastre === 'mitoyen') contact = hv != null ? Math.min(hv, H) : H;
        }
        return {
          index: i, numero: ++num, type, typeAuto, typeCadastre, manuel: !!reg.type, auto, reglage: reg,
          longueur, n, milieu, orientation: M.orientation(GEO.azimut(milieu, n)),
          hauteur: lidar, H, sourceH, hv, hspm: hspm || null, niveaux: niv || null,
          surfFacade: H && type !== 'coupe' ? (H - contact) * longueur : null,
          surfMitoyen: H && type !== 'coupe' ? contact * longueur : null
        };
      });
      return { trou: an.trou, sommets: s, murs };
    });
    const murs = anneaux.flatMap(a => a.murs);
    const somme = f => murs.filter(f).reduce((t, m) => t + m.longueur, 0);
    const avecH = murs.filter(m => m.H && m.type !== 'coupe');
    const toiture = M.pansToiture(g, anneaux.map(a => a.sommets), Math.abs(aire));
    if (toiture) toiture.pans.forEach((p, i) => {
      p.lettre = lettre(i); p.couleur = COULEURS_PANS[i % COULEURS_PANS.length];
      p.orientation = p.pente < 7 || !p.descente ? null : M.orientation(GEO.azimut(p.centre, p.descente));
    });
    // immeuble haussmannien : toit à la Mansart (brisis + terrasson) à la place des pans
    if (toiture && !toiture.terrasse) toiture.mansart = M.mansart(g, anneaux, toiture.pans, Math.abs(aire));
    return {
      anneaux, murs, aire, saisie, niveauxBat,
      toit: M.hauteursToit(g, anneaux.map(a => a.sommets)),
      toiture,
      surfToiture: toiture ? (toiture.terrasse ? Math.abs(aire) : (toiture.mansart ? toiture.mansart.pans : toiture.pans).reduce((t, p) => t + p.reelle, 0)) : null,
      facades: somme(m => m.type === 'facade' || m.type === 'cour'),
      mitoyens: somme(m => m.type === 'mitoyen'),
      surfFacades: avecH.length ? avecH.reduce((t, m) => t + m.surfFacade, 0) : null,
      surfMitoyens: avecH.length ? avecH.reduce((t, m) => t + m.surfMitoyen, 0) : null,
      murSansHauteur: murs.filter(m => !m.H && m.type !== 'coupe' && m.longueur >= 0.6).length,
      perimetre: somme(() => true)
    };
  }

  /* ---------- Formatage ---------- */
  const texteHauteur = h => !h ? '—' : (h.haut - h.bas > 1 ? nb(h.bas, 1) + ' → ' + nb(h.haut, 1) + ' m' : nb(h.mediane, 1) + ' m');
  const echap = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- Dessin ---------- */
  let survol = null;

  /* Le segment a-b touche-t-il le rectangle r ? (coordonnées écran) */
  function segmentDansBoite(a, b, r) {
    const dedans = p => p.x >= r.x1 && p.x <= r.x2 && p.y >= r.y1 && p.y <= r.y2;
    if (dedans(a) || dedans(b)) return true;
    const coupe = (p, q, u, v) => {
      const d = (q.x - p.x) * (v.y - u.y) - (q.y - p.y) * (v.x - u.x);
      if (!d) return false;
      const t = ((u.x - p.x) * (v.y - u.y) - (u.y - p.y) * (v.x - u.x)) / d;
      const w = ((u.x - p.x) * (q.y - p.y) - (u.y - p.y) * (q.x - p.x)) / d;
      return t >= 0 && t <= 1 && w >= 0 && w <= 1;
    };
    const c = [{ x: r.x1, y: r.y1 }, { x: r.x2, y: r.y1 }, { x: r.x2, y: r.y2 }, { x: r.x1, y: r.y2 }];
    return c.some((u, i) => coupe(a, b, u, c[(i + 1) % 4]));
  }

  /* Deux segments se croisent-ils ? (coordonnées écran) */
  function croise(p, q, u, v) {
    const d = (q.x - p.x) * (v.y - u.y) - (q.y - p.y) * (v.x - u.x);
    if (!d) return false;
    const t = ((u.x - p.x) * (v.y - u.y) - (u.y - p.y) * (v.x - u.x)) / d;
    const w = ((u.x - p.x) * (q.y - p.y) - (u.y - p.y) * (q.x - p.x)) / d;
    return t > 0.001 && t < 0.999 && w > 0.001 && w < 0.999;
  }

  /* Place chaque étiquette sur la place libre la plus proche de son mur :
     pas de chevauchement, pas de mur sous l'étiquette, le moins de traits croisés possible,
     de préférence hors du bâtiment. */
  /* Le segment p-q touche-t-il le rectangle tourné (centre c, axes u/n, demi-tailles hw/hh) ? */
  function segmentDansRect(p, q, c, u, n, hw, hh) {
    const loc = a => ({ x: (a.x - c.x) * u.x + (a.y - c.y) * u.y, y: (a.x - c.x) * n.x + (a.y - c.y) * n.y });
    return segmentDansBoite(loc(p), loc(q), { x1: -hw, x2: hw, y1: -hh, y2: hh });
  }

  /* Cotes à la manière d'un plan : ligne de cote parallèle au mur, lignes d'attache, traits obliques,
     texte « n° longueur » le long du mur. Les murs trop courts (ou sans place) passent aux étiquettes. */
  function placerCotes(r) {
    const ecran = p => carte.latLngToLayerPoint(versLatLng(p));
    const segs = r.anneaux.flatMap(an => an.murs.map(m => [ecran(an.sommets[m.index]), ecran(an.sommets[(m.index + 1) % an.sommets.length])]));
    const cotes = {}, boites = [], restants = [];
    for (const m of r.murs.slice().sort((a, b) => b.longueur - a.longueur)) {
      const an = r.anneaux.find(x => x.murs.includes(m));
      const A = ecran(an.sommets[m.index]), B = ecran(an.sommets[(m.index + 1) % an.sommets.length]);
      const Lp = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      const u = { x: (B.x - A.x) / Lp, y: (B.y - A.y) / Lp };
      const c0 = ecran(m.milieu), c1 = ecran(M.add(m.milieu, m.n));
      let n = { x: c1.x - c0.x, y: c1.y - c0.y };
      const ln = Math.hypot(n.x, n.y) || 1; n = { x: n.x / ln, y: n.y / ln };
      const w = (String(m.numero).length + nb(m.longueur).length + 3) * 7 + 8, h = 15;
      if (Lp < w + 16) { restants.push(m); continue; }
      let ok = null;
      for (const d of [14, 30, 46]) {
        const c = { x: (A.x + B.x) / 2 + n.x * (d + 9), y: (A.y + B.y) / 2 + n.y * (d + 9) };
        const hw = Math.abs(u.x) * w / 2 + Math.abs(n.x) * h / 2, hh = Math.abs(u.y) * w / 2 + Math.abs(n.y) * h / 2;
        const bx = { x: c.x, y: c.y, x1: c.x - hw, x2: c.x + hw, y1: c.y - hh, y2: c.y + hh };
        if (boites.some(o => bx.x1 < o.x2 && bx.x2 > o.x1 && bx.y1 < o.y2 && bx.y2 > o.y1)) continue;
        if (segs.some(sg => segmentDansRect(sg[0], sg[1], c, u, n, w / 2 + 2, h / 2 + 2))) continue;
        ok = { d, c, bx }; break;
      }
      if (!ok) { restants.push(m); continue; }
      const P = (p, k) => ({ x: p.x + n.x * k, y: p.y + n.y * k });
      const t = { x: (u.x + n.x) * 3.5, y: (u.y + n.y) * 3.5 };
      const D1 = P(A, ok.d), D2 = P(B, ok.d);
      let ang = Math.atan2(u.y, u.x) * 180 / Math.PI;
      if (ang > 90) ang -= 180; if (ang < -90) ang += 180;
      cotes[m.numero] = {
        traits: [[P(A, 3), P(A, ok.d + 4)], [P(B, 3), P(B, ok.d + 4)], [D1, D2],
          [{ x: D1.x - t.x, y: D1.y - t.y }, { x: D1.x + t.x, y: D1.y + t.y }], [{ x: D2.x - t.x, y: D2.y - t.y }, { x: D2.x + t.x, y: D2.y + t.y }]],
        texte: ok.c, ang
      };
      boites.push(ok.bx);
    }
    return { cotes, restants, boites };
  }

  function placerEtiquettes(r, bat, murs = r.murs, boitesInit = []) {
    const ecran = p => carte.latLngToLayerPoint(versLatLng(p));
    const anneauxL93 = bat.anneaux.map(a => a.sommets);
    const segments = r.anneaux.flatMap(an => an.murs.map(m =>
      [ecran(an.sommets[m.index]), ecran(an.sommets[(m.index + 1) % an.sommets.length])]));
    const boites = boitesInit.slice(), traits = [];
    const places = {};
    const ordre = murs.slice().sort((a, b) => a.longueur - b.longueur); // les petits murs d'abord : ils ont le moins de choix
    for (const m of ordre) {
      const c = ecran(m.milieu), c2 = ecran(M.add(m.milieu, m.n));
      let nx = c2.x - c.x, ny = c2.y - c.y;
      const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
      const w = (String(m.numero).length + nb(m.longueur).length + 3) * 7 + 14, h = 20;
      let meilleur = null;
      for (let d = 14; d <= 170; d += 7) {
        for (let k = 0; k < 32; k++) {
          const ang = k * Math.PI / 16;
          const dx = Math.cos(ang), dy = Math.sin(ang);
          const x = c.x + dx * (d + Math.abs(dx) * w / 2), y = c.y + dy * (d + Math.abs(dy) * h / 2);
          const bx = { x, y, x1: x - w / 2 - 3, x2: x + w / 2 + 3, y1: y - h / 2 - 2, y2: y + h / 2 + 2 };
          if (boites.some(o => bx.x1 < o.x2 && bx.x2 > o.x1 && bx.y1 < o.y2 && bx.y2 > o.y1)) continue;
          if (segments.some(sg => segmentDansBoite(sg[0], sg[1], bx))) continue;
          const p = { x, y };
          let score = d;
          score += 25 * (1 - (dx * nx + dy * ny));                        // devant le mur de préférence
          score += 90 * segments.filter(sg => croise(c, p, sg[0], sg[1])).length;  // trait qui traverse un mur
          score += 120 * traits.filter(t => croise(c, p, t[0], t[1])).length;      // traits qui se croisent
          score += 60 * boites.filter(o => segmentDansBoite(c, p, o)).length;     // trait sous une étiquette
          const ll = carte.layerPointToLatLng([x, y]);
          if (M.dansPolygone(GEO.versL93(ll.lng, ll.lat), anneauxL93)) score += 40; // sur le toit
          if (!meilleur || score < meilleur.score) meilleur = { score, bx };
        }
        if (meilleur && meilleur.score < d + 30) break; // assez bon et proche : inutile de chercher plus loin
      }
      const bx = meilleur ? meilleur.bx : { x: c.x + nx * 30, y: c.y + ny * 30, x1: 0, x2: 0, y1: 0, y2: 0 };
      boites.push(bx);
      traits.push([c, { x: bx.x, y: bx.y }]);
      places[m.numero] = { centre: carte.layerPointToLatLng([bx.x, bx.y]), pied: versLatLng(m.milieu) };
    }
    return places;
  }

  function dessiner() {
    calqueBat.clearLayers(); calqueEtiq.clearLayers();
    const zoomOk = carte.getZoom() >= 18;
    for (const bat of batiments) {
      const r = calculer(bat);
      const actif = bat.id === selection || multi.has(bat.id);
      const principal = bat.id === selection;
      const pro = modeCarte === 'pro', COUL = pro ? COULEURS_PRO : COULEURS;
      L.polygon(r.anneaux.map(a => a.sommets.map(versLatLng)), {
        stroke: false, interactive: false,
        fillColor: COUL.facade, fillOpacity: actif ? (pro ? 0.16 : 0.12) : 0.06
      }).addTo(calqueBat);
      for (const an of r.anneaux) {
        const N = an.sommets.length;
        for (const m of an.murs) {
          const pts = [an.sommets[m.index], an.sommets[(m.index + 1) % N]].map(versLatLng);
          const enSurvol = actif && survol === m.numero;
          // traits fins et réguliers : liseré clair discret pour rester lisible sur la photo
          const ep = enSurvol ? 5 : (actif ? 3 : 2);
          if (!pro) L.polyline(pts, { color: '#ffffff', weight: ep + 2, opacity: actif ? 0.85 : 0.6, interactive: false, lineCap: 'butt' }).addTo(calqueBat);
          L.polyline(pts, {
            color: enSurvol ? SURVOL : COUL[m.type], weight: ep, interactive: false, lineCap: 'butt',
            dashArray: TIRET(m.type) && !enSurvol ? (m.type === 'coupe' ? '2 4' : '6 4') : null, opacity: actif ? 1 : 0.75
          }).addTo(calqueBat);
        }
      }
      if (!principal || !zoomOk || !$('#cal-cotes').checked) continue;
      const { cotes, restants, boites } = placerCotes(r);
      const places = placerEtiquettes(r, bat, restants, boites);
      const ll = p => carte.layerPointToLatLng([p.x, p.y]);
      for (const m of r.murs) {
        const enSurvol = survol === m.numero, coul = enSurvol ? SURVOL : COUL[m.type];
        const texte = '<i style="background:' + coul + '">' + m.numero + '</i>' + nb(m.longueur);
        const c = cotes[m.numero];
        let mk;
        if (c) {
          c.traits.forEach((tr, k) => L.polyline(tr.map(ll), { color: pro ? '#c9d1d9' : '#4b5563', weight: k > 2 ? 1.2 : 0.8, opacity: 0.9, interactive: false }).addTo(calqueEtiq));
          mk = L.marker(ll(c.texte), { icon: L.divIcon({ className: 'etiq-ancre', iconSize: null,
            html: '<span class="cote' + (enSurvol ? ' survol' : '') + '" style="transform:translate(-50%,-50%) rotate(' + c.ang.toFixed(1) + 'deg)">' + texte + '</span>' }) });
        } else {
          const pl = places[m.numero];
          L.polyline([pl.pied, pl.centre], { color: pro ? '#c9d1d9' : '#4b5563', weight: 0.8, interactive: false }).addTo(calqueEtiq);
          L.circleMarker(pl.pied, { radius: 2, color: coul, fillColor: coul, fillOpacity: 1, weight: 1, interactive: false }).addTo(calqueEtiq);
          mk = L.marker(pl.centre, { icon: L.divIcon({ className: 'etiq-ancre', iconSize: null,
            html: '<span class="etiquette' + (enSurvol ? ' survol' : '') + '">' + texte + '</span>' }) });
        }
        mk.addTo(calqueEtiq);
        mk.on('mouseover', () => { if (survol !== m.numero) { survol = m.numero; dessiner(); marquerLigne(); } });
        mk.on('mouseout', () => { survol = null; dessiner(); marquerLigne(); });
        mk.on('click', ev => {
          L.DomEvent.stopPropagation(ev);
          murEdite = m.numero; afficherDetail();
          const tr = document.querySelector('#detail tr.edite'); if (tr) tr.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
      }
    }
  }
  function marquerLigne() {
    document.querySelectorAll('#detail tbody tr').forEach(tr => tr.classList.toggle('survol', +tr.dataset.n === survol));
  }
  carte.on('zoomend', dessiner);

  /* ---------- Panneau ---------- */
  function afficherListe() {
    const ul = $('#liste');
    if (!batiments.length) {
      $('#compte').textContent = '0';
      ul.innerHTML = '<li class="vide"><b>Pour mesurer un bâtiment</b><ol>' +
        '<li>Cherchez l’adresse en haut de la page</li><li>Zoomez sur la carte</li>' +
        '<li>Cliquez sur le toit du bâtiment</li></ol></li>';
      return;
    }
    $('#compte').textContent = batiments.length;
    ul.innerHTML = batiments.map(b => {
      const r = calculer(b);
      return '<li data-id="' + b.id + '" class="' + (b.id === selection ? 'actif' : multi.has(b.id) ? 'actif second' : '') + '">' +
        '<span class="nom">' + echap(b.nom) + '<button class="renommer" title="Renommer ce bâtiment" aria-label="Renommer">✎</button></span>' +
        '<span class="sous">' + echap(b.adresse || 'Adresse inconnue') + '</span>' +
        '<span class="valeur">' + nb(r.facades) + ' m<small>murs ext.</small></span></li>';
    }).join('') + (batiments.length > 1 && multi.size < 2 ? '<li class="astuce">Maj + clic (sur la liste ou la carte) pour en sélectionner plusieurs : totaux et 3D commune.</li>' : '');
    // renommer : crayon ou double-clic sur le nom
    const renommer = li => {
      const b = batiments.find(x => x.id === li.dataset.id), sp = li.querySelector('.nom');
      if (!b || sp.querySelector('input')) return;
      sp.innerHTML = '<input class="champ-renommer" aria-label="Nouveau nom">';
      const inp = sp.querySelector('input');
      inp.value = b.nom; inp.focus(); inp.select();
      let fini = false;
      const fin = garder => { if (fini) return; fini = true;
        const v = inp.value.trim(); if (garder && v) b.nom = v; sauver(); toutAfficher(); };
      inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') fin(true); else if (e.key === 'Escape') fin(false); };
      inp.onblur = () => fin(true);
      inp.onclick = e => e.stopPropagation();
    };
    ul.querySelectorAll('li[data-id] .renommer').forEach(bt => bt.onclick = ev => { ev.stopPropagation(); renommer(bt.closest('li')); });
    ul.querySelectorAll('li[data-id] .nom').forEach(sp => sp.ondblclick = ev => { ev.stopPropagation(); renommer(sp.closest('li')); });
    ul.querySelectorAll('li[data-id]').forEach(li => li.onclick = ev => {
      const plus = ev.shiftKey || ev.metaKey || ev.ctrlKey;
      selectionner(li.dataset.id, !plus, plus);
    });
  }

  /* Saisie de HSPM / niveaux : valeur vide = automatique ; hors limites = refusée (null : on garde l'ancienne) */
  const LIMITES = { hspm: [1.5, 10], niveaux: [1, 80] };
  const saisieValide = (champ, v) => {
    const t = String(v == null ? '' : v).trim().replace(',', '.');
    if (t === '') return undefined;
    const x = champ === 'niveaux' ? Math.round(+t) : +t, [a, b] = LIMITES[champ];
    if (!(x >= a && x <= b)) { message(champ === 'hspm' ? 'HSPM refusée : saisissez une hauteur entre 1,5 et 10 m.' : 'Niveaux refusés : saisissez un nombre entre 1 et 80.', 'erreur'); return null; }
    return x;
  };
  const appliquerSaisie = (obj, champ, v) => { const x = saisieValide(champ, v); if (x !== null) { obj[champ] = x; message('', ''); } return x !== null; };

  let murEdite = null; // numéro du mur dont le réglage est ouvert
  const TYPES_CHOIX = ['facade', 'cour', 'mitoyen'];

  function afficherDetail() {
    const zone = $('#detail');
    const bat = batiments.find(b => b.id === selection);
    if (!bat) { zone.innerHTML = ''; zone.hidden = true; return; }
    zone.hidden = false;
    const r = calculer(bat);
    const source = bat.source === 'cadastre'
      ? '<span class="source">✓ Plan du cadastre (tracé aux murs)</span>'
      : '<span class="source ko">Absent du cadastre : contour IGN BD TOPO (±' + nb(bat.precisionIGN, 1) + ' m)</span>';
    const nbPetits = bat.anneaux.reduce((t, an) => t + an.sommets.filter((p, i) =>
      M.len(M.sub(an.sommets[(i + 1) % an.sommets.length], p)) < SEUIL_PETIT_MUR).length, 0);
    const etatLidar = bat.erreurLidar ? '<span class="source ko">LiDAR : ' + echap(bat.erreurLidar) + '</span> <button id="btn-relidar" class="secondaire petit">Réessayer</button>'
      : !bat.lidar || (bat.lidar === 'ok' && !grilleDe(bat)) ? '<span class="source attente">Lecture LiDAR…</span>'
      : bat.lidar === 'absent' ? '<span class="source ko">LiDAR HD pas encore disponible ici</span>'
      : '<span class="source">✓ LiDAR HD IGN</span>';
    const ign = bat.ign && bat.ign.hauteur ? '<div class="sous">Référence IGN BD TOPO : ' + nb(bat.ign.hauteur, 1) + ' m' +
      (bat.ign.etages ? ', ' + bat.ign.etages + ' niveau' + (bat.ign.etages > 1 ? 'x' : '') : '') + '</div>' : '';
    const lid = r.murs.filter(m => m.hauteur && m.type !== 'coupe').map(m => m.hauteur.mediane);
    const controle = lid.length ? 'Contrôle LiDAR (dessus du toit au droit des murs) : ' +
      (Math.max(...lid) - Math.min(...lid) > 0.5 ? nb(Math.min(...lid), 1) + ' à ' + nb(Math.max(...lid), 1) : nb(lid[0], 1)) + ' m' : '';

    const surfTxt = v => v != null ? nb(v, 1) + ' m²' : '—';
    const lignes = r.murs.map(m => {
      const typeTxt = TYPES[m.type] + (m.auto ? ' <span class="marque" title="Le cadastre colle un bâtiment voisin, mais il est bien plus bas (' + nb(m.hv, 1) + ' m) : la partie au-dessus du voisin est un mur extérieur">voisin bas</span>' : '') +
        (m.manuel ? ' <span class="marque">✎</span>' : '');
      const hTxt = !m.H ? '—' : nb(m.H, 2) + ' m' + (m.sourceH === 'lidar' ? ' <span class="marque" title="Hauteur LiDAR : dessus du toit">LiDAR</span>' : '');
      let ligne = '<tr data-n="' + m.numero + '" class="' + (murEdite === m.numero ? 'edite' : '') + '">' +
        '<td><span class="num" style="--c:' + COULEURS[m.type] + '">' + m.numero + '</span></td>' +
        '<td><span class="type' + (TIRET(m.type) ? ' tiret' : '') + '" style="--c:' + COULEURS[m.type] + '">' + typeTxt + '</span></td>' +
        '<td class="chiffre">' + nb(m.longueur) + ' m</td>' +
        '<td>' + m.orientation.quatre + '</td>' +
        '<td class="chiffre">' + hTxt + '</td>' +
        '<td class="chiffre">' + (m.type === 'coupe' ? '—' : surfTxt(m.surfFacade)) +
          (m.surfMitoyen > 0.05 ? '<small class="dessus">+ ' + nb(m.surfMitoyen, 1) + ' mitoyen</small>' : '') + '</td></tr>';
      if (murEdite === m.numero) {
        const rg = m.reglage || {};
        ligne += '<tr class="reglage"><td colspan="6"><div class="reglage-mur">' +
          '<label>Type <select id="rg-type"><option value="">Automatique (' + TYPES[m.typeAuto] + ')</option>' +
            TYPES_CHOIX.map(t => '<option value="' + t + '"' + (rg.type === t ? ' selected' : '') + '>' + TYPES[t] + '</option>').join('') + '</select></label>' +
          '<label>HSPM <input id="rg-hspm" type="text" inputmode="decimal" value="' + (rg.hspm || '') + '" placeholder="' + (bat.hspm ? nb(+bat.hspm, 2) : '—') + '"> m</label>' +
          '<label>Niveaux <input id="rg-niv" type="number" step="1" min="1" max="60" value="' + (rg.niveaux || '') + '" placeholder="' + (r.niveauxBat || '—') + '"></label>' +
          '<button id="rg-raz" class="secondaire petit">Réinitialiser</button>' +
          '<p>' + (m.typeCadastre === 'mitoyen'
            ? 'Cadastre : bâtiment voisin collé à ce mur.' + (m.hv != null ? ' Hauteur du voisin (LiDAR, à 1,5–3 m du mur) : <b>' + nb(m.hv, 1) + ' m</b>.' : '')
            : 'Cadastre : aucun bâtiment collé à ce mur.') +
            (m.hauteur ? ' LiDAR du mur : ' + texteHauteur(m.hauteur) + '.' : '') + ' Champs vides = valeurs du bâtiment.</p>' +
          '</div></td></tr>';
      }
      return ligne;
    }).join('');

    let toitHtml = '';
    if (r.toiture && r.toiture.pans.length) {
      const t = r.toiture;
      toitHtml = '<div class="pp">Toiture</div>' +
        (t.terrasse
          ? '<p class="aide">Toiture-terrasse détectée (' + nb(t.hauteurTerrasse, 1) + ' m au-dessus du sol). Surface = emprise complète, jusqu’au nu extérieur des murs.</p>'
          : t.mansart
          ? '<table><thead><tr><th>Partie</th><th></th><th class="chiffre">Pente</th><th class="chiffre">Au sol</th><th class="chiffre">Réelle</th></tr></thead><tbody>' +
            t.mansart.pans.map(p => '<tr><td><span class="num" style="--c:#6b7280">' + p.lettre + '</span></td><td>' + p.nom + '</td>' +
              '<td class="chiffre">' + Math.round(p.pente) + '°</td><td class="chiffre">' + nb(p.sol, 1) + ' m²</td>' +
              '<td class="chiffre">' + nb(p.reelle, 1) + ' m²</td></tr>').join('') + '</tbody></table>' +
            '<p class="aide">Toit à la Mansart reconnu (immeuble haussmannien) : corniche à ' + nb(t.mansart.hE, 1) + ' m, brisis jusqu’à ' + nb(t.mansart.hB, 1) +
            ' m, terrasson jusqu’à ' + nb(t.mansart.hTop, 1) + ' m. Le brisis, presque vertical, est mal vu par le laser : sa surface vient du modèle ajusté aux mesures.</p>'
          : '<table><thead><tr><th>Pan</th><th>Orientation</th><th class="chiffre">Pente</th><th class="chiffre">Au sol</th><th class="chiffre">Réelle</th></tr></thead><tbody>' +
            t.pans.map(p => '<tr><td><span class="num" style="--c:#6b7280">' + p.lettre + '</span></td>' +
              '<td>' + (p.orientation ? p.orientation.quatre + ' <span class="gris">' + p.orientation.degres + '°</span>' : 'Plat') + '</td>' +
              '<td class="chiffre">' + Math.round(p.pente) + '°</td><td class="chiffre">' + nb(p.sol, 1) + ' m²</td>' +
              '<td class="chiffre">' + nb(p.reelle, 1) + ' m²</td></tr>').join('') + '</tbody></table>' +
            '<p class="aide">Pans détectés dans le relief LiDAR. Les surfaces au sol couvrent toute l’emprise, jusqu’au nu extérieur des murs (débords non compris). Réelle = au sol ÷ cos(pente). En 3D, survolez un pan pour le repérer.</p>');
    }

    zone.innerHTML =
      '<div class="tete">' +
        '<span class="nom-ligne"><input id="nom" value="' + echap(bat.nom) + '" aria-label="Nom du bâtiment" title="Cliquez pour renommer"><button id="btn-renommer" class="renommer" title="Renommer ce bâtiment" aria-label="Renommer">✎</button></span>' +
        '<input id="adresse" class="adresse" value="' + echap(bat.adresse || '') + '" placeholder="Adresse inconnue : cliquez pour la saisir" aria-label="Adresse">' +
        (bat.parcelle ? '<div class="sous">Parcelle ' + echap(bat.parcelle) + '</div>' : '') +
        '<div class="badges">' + source + etatLidar + '</div>' +
      '</div>' +
      '<div class="pp">Hauteur</div>' +
      '<div class="saisie-h">' +
        '<label>HSPM <input id="hspm" type="text" inputmode="decimal" value="' + (bat.hspm ? String(bat.hspm).replace('.', ',') : '') + '" placeholder="2,50"></label>' +
        '<span>×</span>' +
        '<label><input id="niveaux" type="number" step="1" min="1" max="60" value="' + (bat.niveaux || '') + '" placeholder="' + ((bat.ign && bat.ign.etages) || '—') + '" style="width:40px"> niveaux</label>' +
        '<span>=</span><b>' + (r.saisie ? nb(+bat.hspm * r.niveauxBat, 2) + ' m' : '—') + '</b>' +
        '<p>' + (r.saisie ? 'Surface de façade = HSPM × niveaux × longueur (sans épaisseur de plancher).'
          : '<b>Saisissez la HSPM.</b> En attendant, les surfaces utilisent la hauteur LiDAR (dessus du toit), plus haute que la HSPM.') + '</p>' +
      '</div>' +
      '<div class="cartes-synth">' +
        '<div class="carte-s"><span>Murs extérieurs</span><b>' + surfTxt(r.surfFacades) + '</b><small>' + nb(r.facades) + ' m de long</small></div>' +
        '<div class="carte-s"><span>Mitoyens</span><b>' + surfTxt(r.surfMitoyens) + '</b><small>' + nb(r.mitoyens) + ' m de long</small></div>' +
        '<div class="carte-s"><span>Toiture' + (r.toiture && r.toiture.terrasse ? ' terrasse' : '') + '</span><b>' + surfTxt(r.surfToiture) + '</b><small>surface réelle</small></div>' +
      '</div>' +
      (() => {
        const g = M.parOrientation(r.murs);
        if (!g.length) return '';
        return '<div class="pp">Murs extérieurs par orientation</div><div class="orient4">' +
          g.map(e => '<div class="o4"><div class="o4-tete"><b>' + e.orientation + '</b><span>' + (e.longueur ? nb(e.longueur) + ' m' : '') + '</span><span' + (e.sansH ? ' title="' + e.sansH + ' mur(s) sans hauteur non compté(s) : saisissez la HSPM"' : '') + '>' + (e.surface > 0 ? nb(e.surface, 1) + ' m²' + (e.sansH ? ' *' : '') : '—') + '</span></div>' +
            e.details.map(d => '<div class="o4-mur" data-n="' + d.numero + '"><i style="background:' + COULEURS[d.type] + '">' + echap(d.nom) + '</i>' +
              '<span class="gris">' + (d.haut ? 'mitoyen, partie haute' : TYPES[d.type].toLowerCase()) + '</span>' +
              '<span>' + (d.longueur != null ? nb(d.longueur) + ' m' : '') + '</span><span>' + (d.surface != null ? nb(d.surface, 1) + ' m²' : '—') + '</span></div>').join('') +
            '</div>').join('') + '</div>';
      })() +
      '<details class="details-bat"><summary>Détails</summary><table class="synthese"><tbody>' +
        '<tr><td>Emprise au sol</td><td class="n">' + nb(r.aire, 1) + ' m²</td></tr>' +
        '<tr><td>Périmètre</td><td class="n">' + nb(r.perimetre) + ' m</td></tr>' +
        '<tr><td>Hauteur max (LiDAR)</td><td class="n">' + (r.toit ? nb(r.toit.max, 1) + ' m' : '—') + '</td></tr>' +
        (controle ? '<tr><td colspan="2" class="gris">' + controle + '</td></tr>' : '') +
        (bat.ign && bat.ign.hauteur ? '<tr><td colspan="2" class="gris">Référence IGN BD TOPO : ' + nb(bat.ign.hauteur, 1) + ' m' + (bat.ign.etages ? ', ' + bat.ign.etages + ' niveau' + (bat.ign.etages > 1 ? 'x' : '') : '') + '</td></tr>' : '') +
      '</tbody></table></details>' +
      (nbPetits ? '<label class="option"><input type="checkbox" id="rattacher"' + (bat.rattacher ? ' checked' : '') + '> ' +
        'Rattacher les petits murs (moins de 30 cm) à leurs voisins <span class="gris">' + nbPetits + ' concerné' + (nbPetits > 1 ? 's' : '') + '</span></label>' : '') +
      '<div class="outils">' +
        (bat.origine ? '<button id="btn-annuler">Annuler la coupe</button>' : '') +
        (bat.fusionDe ? '<button id="btn-separer" title="Retrouver les bâtiments d’avant la réunion">Séparer</button>' : '') +
        '<button id="btn-3d" class="primaire">Vue 3D</button>' +
        '<button id="btn-couper">Couper</button>' +
        '<button id="btn-suppr" class="danger">Supprimer</button>' +
      '</div>' +
      '<div class="pp">Tous les murs</div>' +
      '<table class="murs"><thead><tr><th>N°</th><th>Type</th><th class="chiffre">Long.</th><th>Orient.</th><th class="chiffre">Hauteur</th><th class="chiffre">Surface</th></tr></thead>' +
      '<tbody>' + lignes + '</tbody></table>' +
      '<p class="aide">Cliquez sur un mur (ligne ou étiquette sur la carte) pour changer son type, sa HSPM ou son nombre de niveaux. ' +
      'Un mur que le cadastre colle à un voisin nettement plus bas (moins de la moitié de sa hauteur) est compté en façade, la partie contre le voisin restant en mitoyen. ' +
      'Orientation = direction vers laquelle le mur regarde.' +
      (r.murSansHauteur ? ' <b>' + r.murSansHauteur + ' mur(s) sans hauteur ne sont pas comptés dans les surfaces.</b>' : '') + '</p>' + toitHtml +
      '<div class="pp">Mesures manuelles</div>' +
      ((bat.mesures || []).length
        ? '<table class="mesures"><thead><tr><th>Nom</th><th>Vue</th><th class="chiffre">Valeur</th><th></th></tr></thead><tbody>' +
          bat.mesures.map((m, i) => '<tr><td><input class="nom-mesure" data-i="' + i + '" value="' + echap(m.nom) + '"></td>' +
            '<td>' + (m.vue === '3D' ? '3D' : 'Plan') + '</td>' +
            '<td class="chiffre">' + (m.type === 'surface' ? nb(m.valeur, 2) + ' m²' : nb(m.valeur) + ' m') +
              (m.type === 'distance' && m.vue === '3D' ? '<small class="dessus">horiz. ' + nb(m.horizontale) + ' · haut. ' + nb(m.verticale) + '</small>' : '') +
              (m.type === 'surface' && m.perimetre ? '<small class="dessus">périm. ' + nb(m.perimetre) + ' m</small>' : '') +
              (m.ecartPlan > 0.3 ? '<small class="dessus">points hors plan : ' + nb(m.ecartPlan, 1) + ' m</small>' : '') + '</td>' +
            '<td><button class="ico-btn suppr-mesure" data-i="' + i + '" title="Supprimer cette mesure">✕</button></td></tr>').join('') + '</tbody></table>'
        : '<p class="aide">Aucune mesure. Outils « Distance » (D) et « Surface » (S) dans la barre du haut, ou dans la vue 3D pour mesurer une hauteur ou la surface d’une façade ou d’un pan de toit.</p>');

    $('#nom').onchange = e => { bat.nom = e.target.value.trim() || bat.nom; sauver(); afficherListe(); };
    $('#nom').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
    $('#btn-renommer').onclick = () => { $('#nom').focus(); $('#nom').select(); };
    $('#adresse').onchange = e => { bat.adresse = e.target.value.trim(); sauver(); afficherListe(); };
    $('#hspm').onchange = e => { appliquerSaisie(bat, 'hspm', e.target.value); sauver(); toutAfficher(); };
    $('#niveaux').onchange = e => { appliquerSaisie(bat, 'niveaux', e.target.value); sauver(); toutAfficher(); };
    $('#btn-suppr').onclick = () => {
      if (!confirm('Supprimer « ' + bat.nom + ' » de la liste ?')) return;
      batiments = batiments.filter(b => b !== bat); multi.delete(bat.id); selection = multi.size ? [...multi][0] : null; sauver(); toutAfficher(); nettoyerGrilles();
    };
    $('#btn-couper').onclick = () => demarrerCoupe(bat);
    $('#btn-3d').onclick = () => ouvrir3D(bat);
    if ($('#btn-relidar')) $('#btn-relidar').onclick = () => { mesurerHauteurs(bat); afficherDetail(); };
    if ($('#rattacher')) $('#rattacher').onchange = e => { bat.rattacher = e.target.checked; murEdite = null; sauver(); toutAfficher(); };
    if ($('#btn-separer')) $('#btn-separer').onclick = () => {
      const pos = batiments.indexOf(bat);
      batiments.splice(pos, 1, ...bat.fusionDe);
      multi.clear();
      sauver();
      chargerGrilles(bat.fusionDe).then(() => toutAfficher());
      message('Réunion annulée : les bâtiments sont de nouveau séparés.', 'info');
      selectionner(bat.fusionDe[0].id, false);
    };
    if ($('#btn-annuler')) $('#btn-annuler').onclick = () => {
      const freres = batiments.filter(b => b.coupeDe === bat.coupeDe);
      const pos = batiments.indexOf(freres[0]);
      batiments = batiments.filter(b => b.coupeDe !== bat.coupeDe);
      batiments.splice(pos, 0, bat.origine);
      sauver();
      message('Coupe annulée : le bâtiment est revenu d’un seul tenant.', 'info');
      selectionner(bat.origine.id, false);
    };
    zone.querySelectorAll('.nom-mesure').forEach(inp => inp.onchange = () => {
      bat.mesures[+inp.dataset.i].nom = inp.value.trim() || bat.mesures[+inp.dataset.i].nom; sauver(); dessinerMesuresEnregistrees();
    });
    zone.querySelectorAll('.suppr-mesure').forEach(bt => bt.onclick = () => {
      bat.mesures.splice(+bt.dataset.i, 1); sauver(); toutAfficher();
    });
    const mE = r.murs.find(m => m.numero === murEdite);
    if (mE) {
      const maj = champs => { changerReglageMur(bat, mE.milieu, champs); sauver(); toutAfficher(); };
      $('#rg-type').onchange = e => maj({ type: e.target.value || undefined });
      $('#rg-hspm').onchange = e => { const x = saisieValide('hspm', e.target.value); if (x === null) afficherDetail(); else maj({ hspm: x }); };
      $('#rg-niv').onchange = e => { const x = saisieValide('niveaux', e.target.value); if (x === null) afficherDetail(); else maj({ niveaux: x }); };
      $('#rg-raz').onclick = () => maj({ type: undefined, hspm: undefined, niveaux: undefined });
    }
    zone.querySelectorAll('tbody tr[data-n]').forEach(tr => {
      tr.onmouseenter = () => { survol = +tr.dataset.n; dessiner(); };
      tr.onmouseleave = () => { survol = null; dessiner(); };
      tr.onclick = () => { murEdite = murEdite === +tr.dataset.n ? null : +tr.dataset.n; afficherDetail(); };
    });
    // survol d'un mur dans le classement par orientation : le mur s'allume sur la carte
    zone.querySelectorAll('.o4-mur[data-n]').forEach(el => {
      el.onmouseenter = () => { survol = +el.dataset.n; el.classList.add('survol'); dessiner(); };
      el.onmouseleave = () => { survol = null; el.classList.remove('survol'); dessiner(); };
    });
  }

  /* Totaux des bâtiments sélectionnés ensemble */
  const batsMulti = () => batiments.filter(b => multi.has(b.id));
  function blocMulti(zone) {
    const bs = batsMulti();
    if (bs.length < 2) return;
    const t = { facades: 0, surfFacades: 0, mitoyens: 0, surfMitoyens: 0, toit: 0, aire: 0, sansH: 0 };
    bs.forEach(b => { const r = calculer(b);
      t.facades += r.facades; t.surfFacades += r.surfFacades; t.mitoyens += r.mitoyens; t.surfMitoyens += r.surfMitoyens;
      t.toit += r.surfToiture || 0; t.aire += r.aire; t.sansH += r.murSansHauteur ? 1 : 0; });
    zone.insertAdjacentHTML('afterbegin', '<div class="bloc-multi"><div class="pp">Sélection : ' + bs.length + ' bâtiments</div>' +
      '<p class="aide">' + bs.map(b => echap(b.nom)).join(' · ') + '</p>' +
      '<table class="synthese"><tbody>' +
      '<tr class="fort"><td>Murs extérieurs</td><td class="chiffre">' + nb(t.facades) + ' m</td><td class="chiffre">' + nb(t.surfFacades, 1) + ' m²</td></tr>' +
      '<tr><td>Mitoyens</td><td class="chiffre">' + nb(t.mitoyens) + ' m</td><td class="chiffre">' + nb(t.surfMitoyens, 1) + ' m²</td></tr>' +
      '<tr><td>Toiture</td><td></td><td class="chiffre">' + nb(t.toit, 1) + ' m²</td></tr>' +
      '<tr><td>Emprise au sol</td><td></td><td class="chiffre">' + nb(t.aire, 1) + ' m²</td></tr>' +
      '</tbody></table>' +
      (t.sansH ? '<p class="aide">' + t.sansH + ' bâtiment(s) ont des murs sans hauteur, non comptés dans les surfaces.</p>' : '') +
      '<p class="aide">Les murs mitoyens entre deux bâtiments sélectionnés sont comptés une fois dans chacun.</p>' +
      '<div class="outils"><button id="btn-3d-multi" class="primaire">Vue 3D des ' + bs.length + ' bâtiments</button>' +
      '<button id="btn-reunir" title="Fusionner les bâtiments sélectionnés (ils doivent se toucher) en un seul bâtiment : les murs entre eux disparaissent">Réunir en un seul bâtiment</button>' +
      '<button id="btn-multi-fin">Ne garder que ' + echap(batiments.find(b => b.id === selection).nom) + '</button></div>' +
      '<div class="pp">Détail : ' + echap(batiments.find(b => b.id === selection).nom) + '</div></div>');
    $('#btn-3d-multi').onclick = () => ouvrir3D(batsMulti());
    $('#btn-multi-fin').onclick = () => selectionner(selection, false);
    $('#btn-reunir').onclick = () => reunir(batsMulti());
  }

  /* Réunit des bâtiments qui se touchent en un seul (annulable avec « Séparer ») */
  function reunir(bs) {
    if (bs.length < 2) return;
    const anneaux = COUPE.fusionner(bs);
    if (!anneaux) { message('Réunion impossible : ces bâtiments ne se touchent pas. Sélectionnez des bâtiments collés les uns aux autres.', 'erreur'); return; }
    const p0 = bs[0];
    const uniques = t => [...new Set(t.filter(Boolean))];
    const rues = bs.map(b => racine(b).cotesRue);
    const bat = {
      id: 'b' + Date.now().toString(36),
      nom: bs.map(b => b.nom).join(' + '),
      adresse: uniques(bs.map(b => b.adresse)).join(' / '),
      parcelle: uniques(bs.map(b => b.parcelle)).join(', '),
      source: bs.every(b => b.source === 'cadastre') ? 'cadastre' : 'bdtopo',
      precisionIGN: Math.max(...bs.map(b => b.precisionIGN || 0)),
      date: new Date().toISOString(),
      anneaux,
      fusionDe: bs,
      reglagesMurs: bs.flatMap(b => b.reglagesMurs || []),
      mesures: bs.flatMap(b => b.mesures || [])
    };
    if (rues.every(Boolean)) bat.cotesRue = rues.flat();
    ['hspm', 'niveaux'].forEach(k => { const v = bs.find(b => b[k]); if (v) bat[k] = v[k]; });
    const pos = Math.min(...bs.map(b => batiments.indexOf(b)));
    batiments = batiments.filter(b => !bs.includes(b));
    batiments.splice(pos, 0, bat);
    multi.clear();
    sauver();
    mesurerHauteurs(bat);
    if (!bat.cotesRue) reperRueCour(bat);
    message(bs.length + ' bâtiments réunis en « ' + bat.nom + ' ». Bouton « Séparer » pour revenir en arrière.', 'info');
    selectionner(bat.id, false);
  }

  function toutAfficher() { dessiner(); afficherListe(); afficherDetail(); blocMulti($('#detail')); dessinerMesuresEnregistrees(); }

  function selectionner(id, centrer, ajouter) {
    if (ajouter && selection) {
      multi.add(selection);
      if (multi.has(id) && multi.size > 1) { // Maj + clic sur un bâtiment déjà choisi : on le retire
        multi.delete(id);
        if (selection === id) { selection = [...multi][multi.size - 1]; murEdite = null; }
        toutAfficher(); return;
      }
      multi.add(id);
    } else multi = new Set([id]);
    if (selection !== id) murEdite = null;
    selection = id;
    toutAfficher();
    const b = batiments.find(x => x.id === id);
    if (b && !b.erreurLidar && (!b.lidar || (b.lidar === 'ok' && !grilleDe(b)))) mesurerHauteurs(b);
    if (centrer) {
      const bat = batiments.find(b => b.id === id);
      carte.fitBounds(L.latLngBounds(bat.anneaux[0].sommets.map(versLatLng)), { maxZoom: 20, padding: [40, 40] });
    }
  }

  function message(texte, type) {
    const el = $('#message');
    el.textContent = texte || '';
    el.className = type || '';
    el.hidden = !texte;
  }

  /* ---------- Lecture d'un bâtiment ---------- */
  const polygones = f => f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const en2D = pc => pc.map(r => r.map(q => [q[0], q[1]]));

  function anneauxDe(pc) {
    return pc.map((ring, i) => {
      const r = M.simplifier(M.nettoyer(ring.map(p => [p[0], p[1]])), 0.05); // points alignés seulement
      return M.orienter(r, i > 0);
    }).filter(r => r.length >= 3);
  }


  let occupe = false;
  async function analyser(lon, lat, ajouter) {
    if (occupe) { message('Lecture du bâtiment précédent en cours, patientez un instant…', 'info'); return; }
    const p = GEO.versL93(lon, lat);
    for (const b of batiments) {
      if (M.dansPolygone(p, b.anneaux.map(a => a.sommets))) { message('', ''); selectionner(b.id, false, ajouter); return; }
    }
    if (carte.getZoom() < 17) { message('Zoomez davantage pour cliquer sur un bâtiment précis.', 'info'); return; }
    occupe = true;
    document.body.classList.add('attente');
    try {
      message('Lecture du cadastre…', 'info');
      const [cad, bdt] = await Promise.all([
        GEO.batimentsCadastre(p[0] - 1, p[1] - 1, p[0] + 1, p[1] + 1),
        GEO.batiments(p[0] - 1, p[1] - 1, p[0] + 1, p[1] + 1).catch(() => [])
      ]);
      let poly = null, source = 'cadastre', precisionIGN = 0;
      for (const f of cad) for (const pc of polygones(f)) if (M.dansPolygone(p, en2D(pc))) poly = pc;
      if (!poly) {
        for (const f of bdt) for (const pc of polygones(f)) if (M.dansPolygone(p, en2D(pc))) {
          poly = pc; source = 'bdtopo'; precisionIGN = f.properties.precision_planimetrique || 2.5;
        }
      }
      if (!poly) { message('Aucun bâtiment à cet endroit. Cliquez bien sur un toit.', 'erreur'); return; }

      const anneaux = anneauxDe(poly);
      const xs = anneaux[0].map(q => q[0]), ys = anneaux[0].map(q => q[1]);
      const bx1 = Math.min(...xs) - 2, bx2 = Math.max(...xs) + 2, by1 = Math.min(...ys) - 2, by2 = Math.max(...ys) + 2;
      const [voisinsF, parcelles, adresse] = await Promise.all([
        source === 'cadastre' ? GEO.batimentsCadastre(bx1, by1, bx2, by2) : GEO.batiments(bx1, by1, bx2, by2),
        GEO.parcelles(p[0], p[1]).catch(() => []),
        GEO.adresseInverse(lon, lat)
      ]);
      const voisins = [];
      for (const f of voisinsF) for (const pc of polygones(f)) {
        if (M.dansPolygone(p, en2D(pc))) continue; // le bâtiment lui-même
        for (const r of pc) voisins.push(M.nettoyer(r.map(v => [v[0], v[1]])));
      }
      M.REG.distMitoyen = source === 'cadastre' ? 0.3 : 1.0;
      const decoupes = anneaux.map((r, i) => M.decouperMitoyens(r, i > 0, voisins, M.REG.distMitoyen));
      const bat = {
        id: 'b' + Date.now().toString(36),
        nom: 'Bâtiment ' + (batiments.length + 1),
        adresse, parcelle: '', source, precisionIGN,
        date: new Date().toISOString(),
        anneaux: decoupes.map((d, i) => ({ trou: i > 0, sommets: d.sommets, types: d.types }))
      };
      const parc = parcelles.find(f => polygones(f).some(pc => M.dansPolygone(p, en2D(pc)))) || parcelles[0];
      if (parc) {
        const pp = parc.properties;
        bat.parcelle = [pp.nom_com, pp.section, pp.numero].filter(Boolean).join(' ');
      }
      batiments.push(bat);
      sauver();
      mesurerHauteurs(bat, p);
      reperRueCour(bat);
      if (source === 'cadastre') message('', '');
      else message('Ce bâtiment n’est pas dessiné au cadastre : contour IGN BD TOPO utilisé, moins précis.', 'erreur');
      selectionner(bat.id, !ajouter, ajouter);
    } catch (e) {
      console.error(e);
      message(e.message || 'Erreur pendant la lecture du bâtiment.', 'erreur');
    } finally {
      occupe = false;
      document.body.classList.remove('attente');
    }
  }

  /* ---------- Aperçu 3D ---------- */
  let bat3D = null; // liste des bâtiments affichés en 3D
  async function ouvrir3D(x) {
    const liste = Array.isArray(x) ? x : [x];
    const bat = liste[0], seul = liste.length === 1;
    if (!seul) { // 3D commune : seulement pour des bâtiments voisins (sinon scène de plusieurs kilomètres, page bloquée)
      const pts = liste.flatMap(b => b.anneaux[0].sommets), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) > 400) {
        message('3D commune impossible : ces bâtiments sont trop éloignés (plus de 400 m). Ouvrez-les un par un.', 'erreur'); return;
      }
    }
    bat3D = liste;
    $('#vue3d').hidden = false;
    $('#titre3d').textContent = 'Vue 3D · ' + (seul ? bat.nom : liste.length + ' bâtiments');
    document.querySelectorAll('.saisie3d').forEach(el => { el.hidden = !seul; });
    if (seul) {
      if (bat.etages && !bat.niveaux) { bat.niveaux = bat.etages; delete bat.etages; sauver(); }
      $('#hspm3d').value = bat.hspm ? String(bat.hspm).replace('.', ',') : '';
      $('#niveaux3d').value = bat.niveaux || '';
      $('#niveaux3d').placeholder = (bat.ign && bat.ign.etages) || '—';
    }
    $('#attente3d').hidden = false;
    $('#attente3d').textContent = 'Préparation de la 3D…';
    try {
      liste.forEach(b => { if (!b.lidar || (b.lidar === 'ok' && !grilleDe(b))) mesurerHauteurs(b); });
      for (let k = 0; k < 120 && liste.some(b => !b.lidar || enCours.has(b.id)); k++) await new Promise(r => setTimeout(r, 250));
      if (bat3D !== liste) return; // une autre 3D a été demandée entre-temps
      const sansLidar = liste.filter(b => b.lidar !== 'ok');
      if (sansLidar.length) $('#attente3d').textContent = 'LiDAR indisponible pour ' + sansLidar.map(b => b.nom).join(', ') + ' : toit non montré.';
      const items = liste.map(b => ({ bat: b, r: calculer(b), grille: grilleDe(b),
        hspm: +b.hspm || 0, niveaux: +b.niveaux || (b.ign && +b.ign.etages) || 0,
        mesures: (b.mesures || []).filter(m => m.vue === '3D') }));
      await VUE3D.ouvrir({ items, COULEURS, conteneur: $('#toile3d'), voisins: $('#voisins3d').checked,
        onMesure: res => enregistrerMesure(res, batDeMesure(res, liste)) });
      if (!sansLidar.length) $('#attente3d').hidden = true;
    } catch (e) {
      console.error(e);
      $('#attente3d').textContent = e.message || 'Aperçu 3D impossible.';
    }
  }
  /* Bâtiment auquel rattacher une mesure 3D : celui qui contient le premier point, sinon le plus proche. */
  function batDeMesure(res, liste) {
    if (liste.length === 1) return liste[0];
    const p = res.points[0];
    const dedans = liste.find(b => M.dansPolygone([p[0], p[1]], b.anneaux.map(a => a.sommets)));
    if (dedans) return dedans;
    let best = liste[0], dm = Infinity;
    for (const b of liste) for (const an of b.anneaux) an.sommets.forEach((q, i) => {
      const d = M.distSegment([p[0], p[1]], q, an.sommets[(i + 1) % an.sommets.length]);
      if (d < dm) { dm = d; best = b; }
    });
    return best;
  }
  $('#fermer3d').onclick = () => { VUE3D.fermer(); $('#vue3d').hidden = true; bat3D = null; };
  const saisie3D = champ => e => {
    if (!bat3D || bat3D.length !== 1) return;
    if (!appliquerSaisie(bat3D[0], champ, e.target.value)) { e.target.value = bat3D[0][champ] || ''; return; }
    sauver(); toutAfficher(); ouvrir3D(bat3D);
  };
  $('#hspm3d').onchange = saisie3D('hspm');
  $('#niveaux3d').onchange = saisie3D('niveaux');

  /* ---------- Découpe ---------- */
  let coupe = null;
  function demarrerCoupe(bat) {
    if (mesure) arreterMesure();
    coupe = { bat, p1: null };
    $('#outil-couper').classList.add('actif'); $('#outil-selection').classList.remove('actif');
    document.body.classList.add('mode-coupe');
    message('Découpe : cliquez un premier point, puis un second de l’autre côté du bâtiment à couper (n’importe quel bâtiment de la liste). Échap pour annuler.', 'info');
  }
  function finirCoupe() {
    coupe = null;
    calqueCoupe.clearLayers();
    document.body.classList.remove('mode-coupe');
    $('#outil-couper').classList.remove('actif'); $('#outil-selection').classList.add('actif');
  }
  carte.on('mousemove', e => {
    if (!coupe || !coupe.p1) return;
    calqueCoupe.clearLayers();
    L.polyline([coupe.ll1, e.latlng], { color: '#000', weight: 2, dashArray: '4 4' }).addTo(calqueCoupe);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && coupe) { finirCoupe(); message('', ''); } });


  /* ---------- Mesure manuelle sur la carte ----------
     Distance (ligne brisée) ou surface (polygone). Les points s'accrochent aux angles et aux murs
     des bâtiments relevés. Calculs en Lambert 93, comme les longueurs du cadastre. */
  let mesure = null;
  const COUL_MESURE = '#3fa7ff';
  const longueurPts = (pts, ferme) => pts.reduce((t, p, i) => i === 0 && !ferme ? t : t + M.len(M.sub(p, pts[(i - 1 + pts.length) % pts.length])), 0);
  const aire = pts => Math.abs(M.aireSignee(pts));

  function outilActif(nom) {
    ['selection', 'distance', 'surface', 'couper'].forEach(k => $('#outil-' + k).classList.toggle('actif', k === nom));
  }
  function demarrerMesure(type) {
    if (coupe) finirCoupe();
    arreterMesure();
    mesure = { type, pts: [], survol: null };
    outilActif(type);
    document.body.classList.add('mode-coupe');
    carte.doubleClickZoom.disable();
    message((type === 'distance' ? 'Distance' : 'Surface') + ' : cliquez les points (ils s’accrochent aux angles et aux murs). ' +
      'Double-clic ou Entrée pour terminer' + (type === 'surface' ? ', ou cliquez sur le premier point' : '') + '. Retour arrière : enlever le dernier point. Échap : annuler.', 'info');
  }
  function arreterMesure() {
    mesure = null;
    calqueMesure.clearLayers();
    document.body.classList.remove('mode-coupe');
    carte.doubleClickZoom.enable();
    outilActif('selection');
  }
  /* Point accroché : angle de bâtiment (10 px), sinon point le plus proche sur un mur (7 px). */
  function accrocher(latlng) {
    const ecran = carte.latLngToLayerPoint(latlng);
    let best = null;
    const tester = (p, d, type) => { if (!best || d < best.d) best = { p, d, type }; };
    for (const b of batiments) {
      for (const an of calculer(b).anneaux) {
        const s = an.sommets, N = s.length;
        for (let i = 0; i < N; i++) {
          const a = carte.latLngToLayerPoint(versLatLng(s[i]));
          const d = a.distanceTo(ecran);
          if (d < 10) tester(s[i], d - 100, 'angle'); // un angle l'emporte sur un mur
          const q = carte.latLngToLayerPoint(versLatLng(s[(i + 1) % N]));
          const vx = q.x - a.x, vy = q.y - a.y, l2 = vx * vx + vy * vy;
          if (!l2) continue;
          const t = Math.max(0, Math.min(1, ((ecran.x - a.x) * vx + (ecran.y - a.y) * vy) / l2));
          const pr = L.point(a.x + vx * t, a.y + vy * t), dm = pr.distanceTo(ecran);
          if (dm < 7) tester(M.add(s[i], M.mul(M.sub(s[(i + 1) % N], s[i]), t)), dm, 'mur');
        }
      }
    }
    if (mesure && mesure.type === 'surface' && mesure.pts.length >= 3) {
      const d = carte.latLngToLayerPoint(versLatLng(mesure.pts[0])).distanceTo(ecran);
      if (d < 10) best = { p: mesure.pts[0], d: -200, type: 'premier' };
    }
    return best || { p: GEO.versL93(latlng.lng, latlng.lat), type: null };
  }
  const libelleCote = (latlng, texte, classe) => L.marker(latlng, { interactive: false, icon: L.divIcon({ className: 'etiq-ancre', iconSize: null,
    html: '<span class="mesure-txt ' + (classe || '') + '">' + texte + '</span>' }) });

  /* Dessine une mesure (en cours ou enregistrée) sur un calque. */
  function dessinerMesure(calque, type, pts, opts = {}) {
    const ll = pts.map(versLatLng), coul = opts.couleur || COUL_MESURE;
    if (type === 'surface' && pts.length >= 3) L.polygon(ll, { color: coul, weight: 1.5, fillColor: coul, fillOpacity: 0.15, dashArray: opts.tirets, interactive: false }).addTo(calque);
    else if (pts.length >= 2) L.polyline(ll, { color: coul, weight: 1.5, dashArray: opts.tirets, interactive: false }).addTo(calque);
    ll.forEach(p => L.circleMarker(p, { radius: 3, color: coul, weight: 1.5, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(calque));
    const segs = type === 'surface' && pts.length >= 3 ? pts.length : pts.length - 1;
    if (!opts.sansSegments) for (let i = 0; i < segs; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], l = M.len(M.sub(b, a));
      if (l > 0.05) libelleCote(versLatLng(M.mul(M.add(a, b), 0.5)), nb(l), 'seg').addTo(calque);
    }
    if (opts.total && pts.length) {
      const c = type === 'surface' && pts.length >= 3 ? M.mul(pts.reduce((t, p) => M.add(t, p), [0, 0]), 1 / pts.length) : pts[pts.length - 1];
      libelleCote(versLatLng(c), opts.total, opts.classe || 'total').addTo(calque);
    }
  }
  const texteMesure = (type, pts) => type === 'surface'
    ? (pts.length >= 3 ? nb(aire(pts), 2) + ' m² · périm. ' + nb(longueurPts(pts, true)) + ' m' : '')
    : nb(longueurPts(pts, false)) + ' m';

  function redessinerMesure() {
    calqueMesure.clearLayers();
    if (!mesure) return;
    const pts = mesure.survol ? mesure.pts.concat([mesure.survol.p]) : mesure.pts;
    dessinerMesure(calqueMesure, mesure.type, pts, { total: texteMesure(mesure.type, pts) });
    if (mesure.survol && mesure.survol.type) {
      L.circleMarker(versLatLng(mesure.survol.p), { radius: 6, color: '#facc15', weight: 2, fill: false, interactive: false }).addTo(calqueMesure);
    }
  }
  function terminerMesure() {
    if (!mesure) return;
    const { type, pts } = mesure;
    const n = type === 'surface' ? 3 : 2;
    if (pts.length < n) { arreterMesure(); message('Mesure annulée : il faut au moins ' + n + ' points.', 'info'); return; }
    const res = type === 'surface'
      ? { type, vue: '2D', valeur: aire(pts), perimetre: longueurPts(pts, true), points: pts }
      : { type, vue: '2D', valeur: longueurPts(pts, false), points: pts };
    arreterMesure();
    enregistrerMesure(res);
  }
  function enregistrerMesure(res, batCible) {
    const bat = batCible || batiments.find(b => b.id === selection);
    const txt = res.type === 'surface' ? nb(res.valeur, 2) + ' m²' : nb(res.valeur) + ' m';
    if (!bat) {
      message('Mesure : ' + txt + '. Sélectionnez un bâtiment avant de mesurer pour l’enregistrer avec lui.', 'info');
      return;
    }
    bat.mesures = bat.mesures || [];
    const k = bat.mesures.filter(m => m.type === res.type).length + 1;
    const m = Object.assign({ id: 'm' + Date.now().toString(36), nom: (res.type === 'surface' ? 'Surface ' : 'Distance ') + k }, res);
    bat.mesures.push(m);
    sauver();
    message('Mesure enregistrée : ' + txt + ' (' + bat.nom + ').', 'info');
    toutAfficher();
    return m;
  }
  function cliqueMesure(e) {
    const a = accrocher(e.latlng);
    if (a.type === 'premier') { terminerMesure(); return; }
    const der = mesure.pts[mesure.pts.length - 1];
    if (der && M.len(M.sub(der, a.p)) < 0.01) return; // double-clic : même point
    mesure.pts.push(a.p);
    redessinerMesure();
  }
  carte.on('mousemove', e => { if (mesure) { mesure.survol = accrocher(e.latlng); redessinerMesure(); } });
  carte.on('dblclick', e => { if (mesure) { L.DomEvent.stop(e); terminerMesure(); } });
  document.addEventListener('keydown', e => {
    if (e.target.matches && e.target.matches('input, select, textarea')) return;
    if (mesure) {
      if (e.key === 'Escape') { arreterMesure(); message('', ''); }
      else if (e.key === 'Enter') terminerMesure();
      else if (e.key === 'Backspace') { e.preventDefault(); mesure.pts.pop(); redessinerMesure(); }
      return;
    }
    if (!$('#vue3d').hidden) return;
    if (e.key === 'd' || e.key === 'D') demarrerMesure('distance');
    if (e.key === 's' || e.key === 'S') demarrerMesure('surface');
  });
  /* Mesures enregistrées du bâtiment sélectionné (vue en plan) */
  function dessinerMesuresEnregistrees() {
    calqueMesures.clearLayers();
    const bat = batiments.find(b => b.id === selection);
    if (!bat || !bat.mesures) return;
    for (const m of bat.mesures) if (m.vue === '2D') {
      dessinerMesure(calqueMesures, m.type, m.points, { couleur: '#a3e635', tirets: '5 4', sansSegments: true, classe: 'total sauve',
        total: m.nom + ' : ' + (m.type === 'surface' ? nb(m.valeur, 2) + ' m²' : nb(m.valeur) + ' m') });
    }
  }

  carte.on('click', e => {
    if (mesure) { cliqueMesure(e); return; }
    if (coupe) {
      const p = GEO.versL93(e.latlng.lng, e.latlng.lat);
      if (!coupe.p1) {
        coupe.p1 = p; coupe.ll1 = e.latlng;
        L.circleMarker(e.latlng, { radius: 4, color: '#000' }).addTo(calqueCoupe);
        return;
      }
      if (M.len(M.sub(p, coupe.p1)) < 0.5) return;
      // on coupe le bâtiment que le trait traverse (le sélectionné d'abord, sinon un autre de la liste)
      const p1 = coupe.p1;
      const candidats = [coupe.bat, ...batsMulti(), ...batiments].filter((b, i, t) => b && t.indexOf(b) === i);
      let bat = null, morceaux = null;
      for (const b of candidats) {
        if (!COUPE.traverse(b, p1, p)) continue;
        const m = COUPE.couper(b, p1, p);
        if (m) { bat = b; morceaux = m; break; }
      }
      finirCoupe();
      if (!morceaux) { message('Le trait ne traverse aucun bâtiment de la liste : rien n’a été coupé. Tracez-le d’un côté à l’autre du bâtiment.', 'erreur'); return; }
      const pos = batiments.indexOf(bat);
      const marque = 'c' + Date.now().toString(36);
      const nouveaux = morceaux.map((anneaux, i) => Object.assign({}, bat, {
        id: bat.id + '-' + (i + 1) + Date.now().toString(36).slice(-3),
        nom: bat.nom + ' – partie ' + (i + 1),
        anneaux, coupeDe: marque, origine: bat, cleGrille: cleGrille(bat)
      }));
      batiments.splice(pos, 1, ...nouveaux);
      sauver();
      message('« ' + bat.nom + ' » coupé en ' + nouveaux.length + ' parties.', 'info');
      multi.delete(bat.id);
      selectionner(nouveaux[0].id, false);
      return;
    }
    const oe = e.originalEvent || {};
    if (carte._rotationRecente && Date.now() - carte._rotationRecente < 400) return; // fin d'une rotation, pas un clic
    analyser(e.latlng.lng, e.latlng.lat, oe.shiftKey || oe.metaKey || oe.ctrlKey);
  });

  const batSel = () => batiments.find(b => b.id === selection);
  $('#outil-selection').onclick = () => { if (coupe) { finirCoupe(); message('', ''); } if (mesure) { arreterMesure(); message('', ''); } };
  $('#outil-distance').onclick = () => demarrerMesure('distance');
  $('#outil-surface').onclick = () => demarrerMesure('surface');
  $('#outil-couper').onclick = () => { if (batiments.length) demarrerCoupe(batSel() || null); else message('Ajoutez d’abord un bâtiment en cliquant sur son toit.', 'info'); };
  $('#outil-3d').onclick = () => { const b = batSel(); if (multi.size > 1) ouvrir3D(batsMulti()); else if (b) ouvrir3D(b); else message('Sélectionnez d’abord un bâtiment.', 'info'); };
  $('#voisins3d').checked = localStorage.getItem('metres-voisins3d') !== 'non';
  $('#voisins3d').onchange = () => { localStorage.setItem('metres-voisins3d', $('#voisins3d').checked ? 'oui' : 'non'); VUE3D.voisins($('#voisins3d').checked); };

  /* ---------- Recherche d'adresse ---------- */
  let minuterie = null, repere = null;
  const champ = $('#recherche'), sugg = $('#suggestions');
  champ.addEventListener('input', () => {
    clearTimeout(minuterie);
    const t = champ.value.trim();
    if (t.length < 3) { sugg.hidden = true; return; }
    minuterie = setTimeout(async () => {
      try {
        const res = await GEO.chercherAdresse(t);
        sugg.innerHTML = res.map((r, i) => '<li data-i="' + i + '">' + echap(r.libelle) + '</li>').join('');
        sugg.hidden = !res.length;
        sugg.querySelectorAll('li').forEach(li => li.onclick = () => {
          const r = res[+li.dataset.i];
          champ.value = r.libelle; sugg.hidden = true;
          carte.setView([r.lat, r.lon], 19);
          if (repere) repere.remove();
          repere = L.circleMarker([r.lat, r.lon], { radius: 7, color: '#2563eb', weight: 3, fillColor: '#fff', fillOpacity: 0.9 }).addTo(carte);
          message('Cliquez maintenant sur le toit du bâtiment.', 'info');
        });
      } catch (e) { sugg.hidden = true; }
    }, 250);
  });
  champ.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const li = sugg.querySelector('li'); if (li) li.click(); }
  });
  document.addEventListener('click', e => { if (!sugg.contains(e.target) && e.target !== champ) sugg.hidden = true; });

  /* ---------- Exports ---------- */
  async function donneesExport() {
    const manquants = batiments.filter(b => !b.lidar || (b.lidar === 'ok' && !grilleDe(b)));
    if (manquants.length) {
      message('Mesure des hauteurs avant l’export (' + manquants.length + ' bâtiment' + (manquants.length > 1 ? 's' : '') + ')…', 'info');
      await Promise.all(manquants.map(b => mesurerHauteurs(b)));
      for (let k = 0; k < 120 && manquants.some(b => enCours.has(b.id)); k++) await new Promise(r => setTimeout(r, 250));
      const ko = manquants.filter(b => !b.lidar || (b.lidar === 'ok' && !grilleDe(b)));
      message(ko.length ? ko.length + ' bâtiment(s) exporté(s) sans hauteurs : serveur LiDAR injoignable.' : '', ko.length ? 'erreur' : '');
    }
    return batiments.map(b => ({ bat: b, r: calculer(b) }));
  }
  $('#btn-excel').onclick = async () => {
    if (!batiments.length) { message('Aucun bâtiment à exporter.', 'erreur'); return; }
    message('Préparation du fichier Excel…', 'info');
    try { await EXPORT.excel(await donneesExport(), TYPES); message('', ''); } catch (e) { console.error(e); message('Export Excel impossible : ' + e.message, 'erreur'); }
  };
  $('#btn-pdf').onclick = async () => {
    if (!batiments.length) { message('Aucun bâtiment à exporter.', 'erreur'); return; }
    message('Préparation du PDF…', 'info');
    try { EXPORT.pdf(await donneesExport(), TYPES, COULEURS); message('', ''); } catch (e) { console.error(e); message('Export PDF impossible : ' + e.message, 'erreur'); }
  };
  $('#btn-vider').onclick = () => {
    if (!batiments.length) return;
    if (!confirm('Effacer tous les bâtiments de la liste ?')) return;
    batiments = []; selection = null; multi = new Set(); sauver(); toutAfficher();
    IDB.vider().catch(() => {}); grillesMem.clear();
  };

  toutAfficher();
  chargerGrilles().finally(() => {
    if (batiments.length) selectionner((batiments.find(b => b.id === selection) || batiments[batiments.length - 1]).id, !selection);
    nettoyerGrilles();
  });
  // bâtiments enregistrés avant le repérage rue / cour : repérés en arrière-plan, l'un après l'autre
  (async () => { for (const b of batiments.slice()) if (!racine(b).cotesRue) await reperRueCour(b); })();
  window.__outil = { batiments: () => batiments, calculer, analyser, carte, grilleDe, IDB,
    vider: () => { batiments = []; selection = null; multi = new Set(); sauver(); toutAfficher(); } };
})();
