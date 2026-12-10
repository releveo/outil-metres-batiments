/* Accès aux données IGN (Géoplateforme) : bâtiments BD TOPO, hauteurs LiDAR HD,
   adresses, parcelles cadastrales. Tout est gratuit et sans clé. */
const GEO = (() => {
  proj4.defs('EPSG:2154',
    '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 ' +
    '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');

  const versL93 = (lon, lat) => proj4('EPSG:4326', 'EPSG:2154', [lon, lat]);
  const versWGS = (x, y) => proj4('EPSG:2154', 'EPSG:4326', [x, y]);

  const WFS = 'https://data.geopf.fr/wfs/ows';
  const WMSR = 'https://data.geopf.fr/wms-r/wms';
  const COUCHE_MNH = 'IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93';

  // serveur IGN saturé (429) ou en panne passagère (502-504) : on réessaie deux fois avant d'abandonner
  async function lireJson(url) {
    let r;
    for (let essai = 0; ; essai++) {
      try { r = await fetch(url); }
      catch (e) { throw new Error('Impossible de joindre les serveurs IGN (connexion internet ?)'); }
      if (r.ok) return r.json();
      if (essai >= 2 || ![429, 502, 503, 504].includes(r.status)) break;
      await new Promise(f => setTimeout(f, 1200 * (essai + 1)));
    }
    throw new Error(r.status === 429 ? 'Serveur IGN surchargé, réessayez dans quelques secondes' : 'Serveur IGN indisponible (erreur ' + r.status + ')');
  }

  function urlWfs(couche, x1, y1, x2, y2, nombre) {
    return WFS + '?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=' + couche +
      '&outputFormat=application/json&srsName=EPSG:2154&COUNT=' + nombre +
      '&BBOX=' + [x1, y1, x2, y2].map(v => v.toFixed(2)).join(',') + ',EPSG:2154';
  }

  /* Bâtiments BD TOPO dont l'emprise touche le rectangle (coordonnées Lambert 93). */
  async function batiments(x1, y1, x2, y2) {
    const d = await lireJson(urlWfs('BDTOPO_V3:batiment', x1, y1, x2, y2, 500));
    return d.features || [];
  }

  /* Bâtiments dessinés au cadastre (tracé aux murs). */
  async function batimentsCadastre(x1, y1, x2, y2, nombre = 500) {
    const d = await lireJson(urlWfs('CADASTRALPARCELS.PARCELLAIRE_EXPRESS:batiment', x1, y1, x2, y2, nombre));
    return d.features || [];
  }

  /* Tronçons de route BD TOPO d'un rectangle (axes des voies, rues privées comprises). */
  async function routes(x1, y1, x2, y2) {
    const d = await lireJson(urlWfs('BDTOPO_V3:troncon_de_route', x1, y1, x2, y2, 2000));
    // une vraie rue : nommée, ou ouverte à tous ; les allées d'accès sans nom réservées aux riverains sont écartées
    return (d.features || []).filter(f => {
      const p = f.properties;
      if (['Sentier', 'Escalier', 'Chemin', 'Piste cyclable'].includes(p.nature)) return false;
      const nom = p.nom_collaboratif_gauche || p.nom_collaboratif_droite || p.cpx_toponyme_route_nommee || p.nom_voie_ban_gauche || p.nom_voie_ban_droite;
      return !!nom || p.acces_vehicule_leger === 'Libre';
    });
  }

  /* Parcelles cadastrales d'un rectangle (pour le dessin du cadastre sur la photo). */
  async function parcellesZone(x1, y1, x2, y2) {
    const d = await lireJson(urlWfs('CADASTRALPARCELS.PARCELLAIRE_EXPRESS:parcelle', x1, y1, x2, y2, 5000));
    return d.features || [];
  }

  /* Parcelles cadastrales touchant un petit carré autour du point. */
  async function parcelles(x, y) {
    const d = await lireJson(urlWfs('CADASTRALPARCELS.PARCELLAIRE_EXPRESS:parcelle',
      x - 0.2, y - 0.2, x + 0.2, y + 0.2, 10));
    return d.features || [];
  }

  /* Grille de hauteurs au-dessus du sol (MNH LiDAR HD, pas de 50 cm).
     Valeurs en mètres ; NaN là où il n'y a pas de donnée. */
  async function hauteurs(x1, y1, x2, y2) {
    const res = 0.5;
    const w = Math.round((x2 - x1) / res), h = Math.round((y2 - y1) / res);
    const data = new Float32Array(w * h).fill(NaN);
    const T = 1000; // taille maximale d'une requête, en pixels
    const taches = [];
    for (let j0 = 0; j0 < h; j0 += T) {
      for (let i0 = 0; i0 < w; i0 += T) {
        const tw = Math.min(T, w - i0), th = Math.min(T, h - j0);
        const bx1 = x1 + i0 * res, by2 = y2 - j0 * res;
        const bx2 = bx1 + tw * res, by1 = by2 - th * res;
        const url = WMSR + '?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=' + COUCHE_MNH +
          '&STYLES=&CRS=EPSG:2154&BBOX=' + [bx1, by1, bx2, by2].join(',') +
          '&WIDTH=' + tw + '&HEIGHT=' + th + '&FORMAT=' + encodeURIComponent('image/x-bil;bits=32');
        taches.push((async () => {
          let r;
          try { r = await fetch(url); }
          catch (e) { throw new Error('Impossible de joindre le serveur LiDAR IGN'); }
          const type = r.headers.get('content-type') || '';
          if (!r.ok || type.indexOf('bil') < 0) return; // pas de donnée sur cette zone
          const buf = await r.arrayBuffer();
          if (buf.byteLength < tw * th * 4) return;
          const dv = new DataView(buf);
          for (let j = 0; j < th; j++) {
            for (let i = 0; i < tw; i++) {
              const v = dv.getFloat32((j * tw + i) * 4, true);
              data[(j0 + j) * w + (i0 + i)] = (v > -50 && v < 1000) ? v : NaN;
            }
          }
        })());
      }
    }
    await Promise.all(taches);
    return { x1, y1, x2, y2, res, w, h, data };
  }

  async function adresseInverse(lon, lat) {
    try {
      const d = await lireJson('https://data.geopf.fr/geocodage/reverse?lon=' + lon.toFixed(6) +
        '&lat=' + lat.toFixed(6) + '&limit=1&index=address');
      const p = d.features && d.features[0] && d.features[0].properties;
      if (!p) return '';
      const rue = [p.housenumber, p.street || p.name].filter(Boolean).join(' ');
      return [rue, [p.postcode, p.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    } catch (e) { return ''; }
  }

  async function chercherAdresse(texte) {
    const d = await lireJson('https://data.geopf.fr/geocodage/search?q=' +
      encodeURIComponent(texte) + '&limit=6&autocomplete=1');
    return (d.features || []).map(f => ({
      libelle: f.properties.label,
      lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1]
    }));
  }

  /* Azimut géographique (0 = Nord, 90 = Est) de la direction n partant du point p (Lambert 93). */
  function azimut(p, n) {
    const a = versWGS(p[0], p[1]);
    const b = versWGS(p[0] + n[0] * 20, p[1] + n[1] * 20);
    const r = Math.PI / 180;
    const la1 = a[1] * r, la2 = b[1] * r, dl = (b[0] - a[0]) * r;
    const y = Math.sin(dl) * Math.cos(la2);
    const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dl);
    return (Math.atan2(y, x) / r + 360) % 360;
  }

  return { versL93, versWGS, batiments, batimentsCadastre, parcelles, parcellesZone, routes, hauteurs, adresseInverse, chercherAdresse, azimut };
})();
