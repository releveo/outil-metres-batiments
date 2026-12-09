/* Exports Excel (ExcelJS) et PDF (jsPDF). */
const EXPORT = (() => {
  const arrondi = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
  const nb = (v, d = 2) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }).replace(/[  ]/g, ' ');
  const dateFr = iso => new Date(iso).toLocaleDateString('fr-FR');
  const horodatage = () => {
    const d = new Date(), z = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + '_' + z(d.getHours()) + 'h' + z(d.getMinutes());
  };
  const texteM = m => (m.type === 'surface' ? nb(m.valeur, 2) + ' m²' : nb(m.valeur) + ' m') +
    (m.type === 'distance' && m.vue === '3D' ? ' (horizontale ' + nb(m.horizontale) + ' m, hauteur ' + nb(m.verticale) + ' m)' : '') +
    (m.perimetre ? ' (périmètre ' + nb(m.perimetre) + ' m)' : '');
  const hTexte = m => !m.H ? '-' : nb(m.H, 2) + ' m' + (m.sourceH === 'lidar' ? ' (LiDAR)' : '');
  const noteHauteurs = (bat, r) => r.saisie
    ? 'Hauteurs : HSPM ' + nb(+bat.hspm, 2) + ' m × ' + r.niveauxBat + ' niveau(x) saisis (sans épaisseur de plancher), sauf murs réglés à part. Surfaces brutes, fenêtres non déduites.'
    : bat.lidar === 'ok' ? 'Hauteurs : LiDAR HD IGN, dessus du toit au droit du mur (HSPM non saisie). Surfaces brutes, fenêtres non déduites.'
    : 'Hauteurs non mesurées : HSPM non saisie et LiDAR HD indisponible.';
  const sourceTexte = bat => bat.source === 'cadastre'
    ? 'Source : plan du cadastre (IGN Parcellaire Express), bâtiment tracé aux murs'
    : 'Bâtiment absent du cadastre : contour IGN BD TOPO (±' + nb(bat.precisionIGN, 1) + ' m)';

  function telecharger(blob, nom) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nom;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  /* ---------- Excel ---------- */
  async function excel(liste, TYPES) {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Métrés des façades';
    const bord = { style: 'thin', color: { argb: 'FFBFBFBF' } };
    const cadre = { top: bord, left: bord, bottom: bord, right: bord };
    const entete = row => row.eachCell(c => {
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
      c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      c.border = cadre;
    });

    const syn = wb.addWorksheet('Synthèse');
    syn.columns = [
      { header: 'Bâtiment', width: 28 }, { header: 'Adresse', width: 40 }, { header: 'Parcelle', width: 24 },
      { header: 'Murs extérieurs (m)', width: 16 }, { header: 'Mitoyens (m)', width: 13 }, { header: 'Périmètre (m)', width: 14 },
      { header: 'Emprise au sol (m²)', width: 16 }, { header: 'Hauteur max (m)', width: 14 }, { header: 'Surface murs extérieurs (m²)', width: 20 }, { header: 'Surface mitoyens (m²)', width: 17 }, { header: 'Surface toiture (m²)', width: 17 }, { header: 'Source', width: 12 }, { header: 'Date', width: 12 }
    ];
    entete(syn.getRow(1));
    syn.getRow(1).height = 30;

    const noms = new Set(['Synthèse']);
    for (const { bat, r } of liste) {
      const row = syn.addRow([bat.nom, bat.adresse || '', bat.parcelle || '', arrondi(r.facades), arrondi(r.mitoyens),
        arrondi(r.perimetre), arrondi(r.aire, 1), r.toit ? arrondi(r.toit.max, 1) : '', r.surfFacades != null ? arrondi(r.surfFacades, 1) : '', r.surfMitoyens != null ? arrondi(r.surfMitoyens, 1) : '', r.surfToiture != null ? arrondi(r.surfToiture, 1) : '', bat.source === 'cadastre' ? 'Cadastre' : 'BD TOPO', dateFr(bat.date)]);
      row.eachCell(c => { c.border = cadre; });
      [4, 5, 6].forEach(i => row.getCell(i).numFmt = '0.00');
      row.getCell(7).numFmt = '0.0'; row.getCell(8).numFmt = '0.0'; row.getCell(9).numFmt = '0.0'; row.getCell(10).numFmt = '0.0'; row.getCell(11).numFmt = '0.0';

      const base = bat.nom.replace(/[\[\]:*?\/\\]/g, '-');
      let nom = base.slice(0, 31), k = 2;
      while (noms.has(nom)) nom = base.slice(0, 27) + ' (' + k++ + ')';
      noms.add(nom);
      const ws = wb.addWorksheet(nom);
      ws.columns = [{ width: 7 }, { width: 18 }, { width: 14 }, { width: 13 }, { width: 12 }, { width: 16 }, { width: 16 }, { width: 14 }];
      ws.addRow([bat.nom]).getCell(1).font = { bold: true, size: 14 };
      ws.addRow([(bat.adresse || 'Adresse inconnue') + (bat.parcelle ? ' – Parcelle ' + bat.parcelle : '')]);
      ws.addRow([sourceTexte(bat)]).getCell(1).font = { italic: true, color: { argb: 'FF666666' } };
      ws.addRow([]);
      entete(ws.addRow(['N°', 'Type', 'Longueur (m)', 'Orientation', 'Azimut (°)', 'Hauteur (m)', 'Source hauteur', 'Surface façade (m²)', 'Surface mitoyenne (m²)']));
      for (const m of r.murs) {
        const l = ws.addRow([m.numero, TYPES[m.type] + (m.manuel ? ' (corrigé)' : m.auto ? ' (voisin bas)' : ''), arrondi(m.longueur), m.orientation.quatre, m.orientation.degres,
          m.H ? arrondi(m.H, 2) : '', m.sourceH === 'saisie' ? 'HSPM × niveaux' : m.sourceH === 'lidar' ? 'LiDAR' : '',
          m.surfFacade != null ? arrondi(m.surfFacade, 1) : '', m.surfMitoyen != null ? arrondi(m.surfMitoyen, 1) : '']);
        l.eachCell(c => { c.border = cadre; });
        l.getCell(3).numFmt = '0.00'; l.getCell(6).numFmt = '0.00'; l.getCell(8).numFmt = '0.0'; l.getCell(9).numFmt = '0.0';
      }
      ws.addRow([]);
      const tot = (lib, v, f = '0.00') => {
        const l = ws.addRow(['', lib, v]);
        l.getCell(2).font = { bold: true }; l.getCell(3).font = { bold: true }; l.getCell(3).numFmt = f;
      };
      tot('Murs extérieurs (m)', arrondi(r.facades));
      tot('Mitoyens (m)', arrondi(r.mitoyens));
      tot('Périmètre (m)', arrondi(r.perimetre));
      tot('Emprise (m²)', arrondi(r.aire, 1), '0.0');
      if (r.toit) tot('Hauteur max (m)', arrondi(r.toit.max, 1), '0.0');
      if (r.surfFacades != null) tot('Surface murs extérieurs (m²)', arrondi(r.surfFacades, 1), '0.0');
      if (r.surfMitoyens != null) tot('Surface mitoyens (m²)', arrondi(r.surfMitoyens, 1), '0.0');
      if (r.surfToiture != null) tot('Surface toiture (m²)' + (r.toiture.terrasse ? ' - terrasse' : ''), arrondi(r.surfToiture, 1), '0.0');
      const gO = MESURE.parOrientation(r.murs);
      if (gO.length) {
        ws.addRow([]);
        ws.addRow(['Murs extérieurs par orientation']).getCell(1).font = { bold: true, size: 12 };
        entete(ws.addRow(['Orient.', 'Murs', 'Longueur (m)', 'Surface façade (m²)']));
        for (const e of gO) {
          const l = ws.addRow([e.orientation, e.murs.join(', '), arrondi(e.longueur), e.surface > 0 ? arrondi(e.surface, 1) : '']);
          l.eachCell(c => { c.border = cadre; }); l.getCell(3).numFmt = '0.00'; l.getCell(4).numFmt = '0.0';
        }
        const t = ws.addRow(['Total', '', arrondi(gO.reduce((a, e) => a + e.longueur, 0)), gO.some(e => e.sansH) ? '' : arrondi(gO.reduce((a, e) => a + e.surface, 0), 1)]);
        t.eachCell(c => { c.border = cadre; c.font = { bold: true }; }); t.getCell(3).numFmt = '0.00'; t.getCell(4).numFmt = '0.0';
        ws.addRow(['', 'Murs extérieurs = façades sur rue et sur cour. « (haut) » = mur mitoyen dont seule la partie au-dessus du voisin est comptée (surface seulement, sa longueur reste en mitoyen). Orientation = direction vers laquelle le mur regarde.']).getCell(2).font = { italic: true, color: { argb: 'FF666666' } };
      }
      if (r.toiture && r.toiture.pans.length && !r.toiture.terrasse) {
        ws.addRow([]);
        ws.addRow([r.toiture.mansart ? 'Toiture à la Mansart' : 'Pans de toiture']).getCell(1).font = { bold: true, size: 12 };
        entete(ws.addRow(['Pan', r.toiture.mansart ? 'Partie' : 'Orientation', 'Pente (°)', 'Au sol (m²)', 'Réelle (m²)']));
        for (const p of (r.toiture.mansart ? r.toiture.mansart.pans : r.toiture.pans)) {
          const l = ws.addRow([p.lettre, p.nom || (p.orientation ? p.orientation.quatre + ' (' + p.orientation.degres + '°)' : 'Plat'), Math.round(p.pente), arrondi(p.sol, 1), arrondi(p.reelle, 1)]);
          l.eachCell(c => { c.border = cadre; });
          l.getCell(4).numFmt = '0.0'; l.getCell(5).numFmt = '0.0';
        }
        if (r.toiture.mansart) ws.addRow(['', 'Toit à la Mansart (immeuble haussmannien) : brisis et terrasson ajustés aux mesures LiDAR ; le brisis, presque vertical, est mal vu par le laser.']).getCell(2).font = { italic: true, color: { argb: 'FF666666' } };
        else ws.addRow(['', 'Pans détectés dans le relief LiDAR ; surfaces au sol couvrant toute l’emprise jusqu’au nu extérieur des murs (débords non compris). Réelle = au sol ÷ cos(pente).']).getCell(2).font = { italic: true, color: { argb: 'FF666666' } };
      }
      if ((bat.mesures || []).length) {
        ws.addRow([]);
        ws.addRow(['Mesures manuelles']).getCell(1).font = { bold: true, size: 12 };
        entete(ws.addRow(['Nom', 'Vue', 'Type', 'Valeur', 'Unité', 'Détail']));
        for (const m of bat.mesures) {
          const l = ws.addRow([m.nom, m.vue === '3D' ? '3D' : 'Plan', m.type === 'surface' ? 'Surface' : 'Distance', arrondi(m.valeur, 2), m.type === 'surface' ? 'm²' : 'm',
            m.type === 'distance' && m.vue === '3D' ? 'horizontale ' + nb(m.horizontale) + ' m, hauteur ' + nb(m.verticale) + ' m' : m.perimetre ? 'périmètre ' + nb(m.perimetre) + ' m' : '']);
          l.eachCell(c => { c.border = cadre; }); l.getCell(4).numFmt = '0.00';
        }
      }
      ws.addRow([]);
      ws.addRow(['', noteHauteurs(bat, r)]).getCell(2).font = { italic: true, color: { argb: 'FF666666' } };
    }
    // Synthèse : toutes les façades de tous les bâtiments, par orientation
    const tousMurs = liste.flatMap(({ bat, r }) => r.murs.map(m => Object.assign({}, m, { etiquette: bat.nom + ' n°' + m.numero })));
    const gT = MESURE.parOrientation(tousMurs);
    if (gT.length) {
      syn.addRow([]);
      syn.addRow(['Murs extérieurs par orientation' + (liste.length > 1 ? ' (tous les bâtiments)' : '')]).getCell(1).font = { bold: true, size: 12 };
      entete(syn.addRow(['Orientation', 'Murs', '', 'Longueur (m)', 'Surface façade (m²)']));
      for (const e of gT) {
        const l = syn.addRow([e.orientation, e.murs.length + ' mur' + (e.murs.length > 1 ? 's' : ''), '', arrondi(e.longueur), e.surface > 0 ? arrondi(e.surface, 1) : '']);
        l.eachCell(c => { c.border = cadre; }); l.getCell(4).numFmt = '0.00'; l.getCell(5).numFmt = '0.0';
      }
      const t = syn.addRow(['Total', '', '', arrondi(gT.reduce((a, e) => a + e.longueur, 0)), gT.some(e => e.sansH) ? '' : arrondi(gT.reduce((a, e) => a + e.surface, 0), 1)]);
      t.eachCell(c => { c.border = cadre; c.font = { bold: true }; }); t.getCell(4).numFmt = '0.00'; t.getCell(5).numFmt = '0.0';
    }
    const buf = await wb.xlsx.writeBuffer();
    telecharger(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      'metres-facades_' + horodatage() + '.xlsx');
  }

  /* ---------- PDF ---------- */
  const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

  function dessinerPlan(doc, r, COULEURS, x, y, w, h) {
    doc.setDrawColor(200); doc.setLineWidth(0.2); doc.rect(x, y, w, h);
    const tous = r.anneaux.flatMap(a => a.sommets);
    const xs = tous.map(p => p[0]), ys = tous.map(p => p[1]);
    const minx = Math.min(...xs), maxx = Math.max(...xs), miny = Math.min(...ys), maxy = Math.max(...ys);
    const marge = 14;
    const k = Math.min((w - 2 * marge) / (maxx - minx || 1), (h - 2 * marge) / (maxy - miny || 1));
    const ox = x + (w - (maxx - minx) * k) / 2, oy = y + (h - (maxy - miny) * k) / 2;
    const P = p => [ox + (p[0] - minx) * k, oy + (maxy - p[1]) * k];
    for (const an of r.anneaux) {
      const N = an.sommets.length;
      for (const m of an.murs) {
        const a = P(an.sommets[m.index]), b = P(an.sommets[(m.index + 1) % N]);
        doc.setDrawColor(...rgb(COULEURS[m.type]));
        doc.setLineWidth(0.8);
        doc.setLineDashPattern(m.type === 'mitoyen' || m.type === 'coupe' ? [1.5, 1.2] : [], 0);
        doc.line(a[0], a[1], b[0], b[1]);
        const c = P(m.milieu);
        const px = c[0] + m.n[0] * 4.5, py = c[1] - m.n[1] * 4.5;
        doc.setFillColor(...rgb(COULEURS[m.type]));
        doc.circle(px, py, 2.3, 'F');
        doc.setFontSize(6.5); doc.setTextColor(255);
        doc.text(String(m.numero), px, py + 0.8, { align: 'center' });
      }
    }
    doc.setLineDashPattern([], 0);
    doc.setTextColor(30);
    // Flèche du Nord géographique (corrigée de la convergence du Lambert 93)
    const centre = [(minx + maxx) / 2, (miny + maxy) / 2];
    const az = GEO.azimut(centre, [0, 1]) * Math.PI / 180;
    const ax = x + w - 10, ay = y + 14, ux = -Math.sin(az), uy = -Math.cos(az);
    doc.setDrawColor(30); doc.setLineWidth(0.5);
    doc.line(ax - ux * 6, ay - uy * 6, ax + ux * 6, ay + uy * 6);
    doc.line(ax + ux * 6, ay + uy * 6, ax + ux * 3 - uy * 2, ay + uy * 3 + ux * 2);
    doc.line(ax + ux * 6, ay + uy * 6, ax + ux * 3 + uy * 2, ay + uy * 3 - ux * 2);
    doc.setFontSize(8); doc.text('N', ax + ux * 9, ay + uy * 9 + 1, { align: 'center' });
    const pas = [1, 2, 5, 10, 20, 50, 100].find(s => s * k > 18) || 100;
    doc.line(x + 6, y + h - 6, x + 6 + pas * k, y + h - 6);
    doc.setFontSize(7); doc.text(pas + ' m', x + 6 + pas * k / 2, y + h - 8, { align: 'center' });
  }

  function tableOrient(doc, g, startY, avecMurs) {
    const sansH = g.some(e => e.sansH);
    doc.autoTable({
      startY,
      head: [avecMurs ? ['Orientation', 'Murs', 'Longueur', 'Surface façade'] : ['Orientation', 'Nombre de murs', 'Longueur', 'Surface façade']],
      body: g.map(e => [e.orientation, avecMurs ? e.murs.join(', ') : String(e.murs.length), nb(e.longueur) + ' m', e.surface > 0 ? nb(e.surface, 1) + ' m²' : '-']),
      foot: [['Total', '', nb(g.reduce((a, e) => a + e.longueur, 0)) + ' m', sansH ? '-' : nb(g.reduce((a, e) => a + e.surface, 0), 1) + ' m²']],
      styles: { fontSize: 9, cellPadding: 1.8 }, headStyles: { fillColor: [15, 23, 42] }, footStyles: { fillColor: [230, 233, 237], textColor: 20 },
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 26 }, 2: { halign: 'right' }, 3: { halign: 'right' } },
      margin: { left: 14, right: 14 }
    });
  }

  function pdf(liste, TYPES, COULEURS) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    liste.forEach(({ bat, r }, idx) => {
      if (idx) doc.addPage();
      doc.setTextColor(20);
      doc.setFontSize(16); doc.text('Métrés des façades', 14, 16);
      doc.setFontSize(12); doc.text(bat.nom, 14, 24);
      doc.setFontSize(9); doc.setTextColor(90);
      doc.text((bat.adresse || 'Adresse inconnue') + (bat.parcelle ? '  –  Parcelle ' + bat.parcelle : ''), 14, 30);
      doc.text(dateFr(bat.date) + '  –  ' + sourceTexte(bat), 14, 35);

      dessinerPlan(doc, r, COULEURS, 14, 40, 182, 95);

      doc.setTextColor(20);
      const y0 = 142;
      const s2 = v => v != null ? nb(v, 1) + ' m²' : '-';
      [['Murs extérieurs (' + nb(r.facades) + ' m)', s2(r.surfFacades)], ['Mitoyens (' + nb(r.mitoyens) + ' m)', s2(r.surfMitoyens)],
        ['Toiture', s2(r.surfToiture)], ['Emprise au sol', nb(r.aire, 1) + ' m²']].forEach((c, i) => {
        const x = 14 + i * 46;
        doc.setFontSize(12); doc.text(c[1], x, y0);
        doc.setFontSize(8); doc.setTextColor(110); doc.text(c[0], x, y0 + 4); doc.setTextColor(20);
      });

      doc.autoTable({
        startY: y0 + 10,
        head: [['N°', 'Type', 'Longueur', 'Orientation', 'Hauteur', 'Surface façade', 'Mitoyen']],
        body: r.murs.map(m => [m.numero, TYPES[m.type], nb(m.longueur) + ' m',
          m.orientation.quatre + ' (' + m.orientation.degres + '°)', hTexte(m),
          m.surfFacade != null ? nb(m.surfFacade, 1) + ' m²' : '-', m.surfMitoyen > 0.05 ? nb(m.surfMitoyen, 1) + ' m²' : '-']),
        styles: { fontSize: 9, cellPadding: 1.8 },
        headStyles: { fillColor: [15, 23, 42] },
        columnStyles: { 0: { halign: 'center', cellWidth: 14, textColor: 255, fontStyle: 'bold' }, 2: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
        didDrawCell: d => {
          if (d.section !== 'body' || d.column.index !== 0) return;
          const m = r.murs[d.row.index];
          const cx = d.cell.x + d.cell.width / 2, cy = d.cell.y + d.cell.height / 2;
          doc.setFillColor(...rgb(COULEURS[m.type]));
          doc.circle(cx, cy, 2.6, 'F');
          doc.setFontSize(7.5); doc.setTextColor(255); doc.setFont(undefined, 'bold');
          doc.text(String(m.numero), cx, cy + 0.9, { align: 'center' });
          doc.setFont(undefined, 'normal');
        },
        margin: { left: 14, right: 14 }
      });
      let y = doc.lastAutoTable.finalY + 6;
      if (y > 275) { doc.addPage(); y = 20; }
      doc.setFontSize(7.5); doc.setTextColor(110);
      doc.text(doc.splitTextToSize('Longueurs calculées sur le dessin du cadastre. Mitoyen = mur collé à un autre bâtiment ' +
        'du cadastre ; si le voisin est bien plus bas, le mur est compté en façade et seule la partie contre le voisin reste mitoyenne. ' +
        'Orientation = direction vers laquelle le mur regarde (0° = Nord). ' + noteHauteurs(bat, r), 182), 14, y);
      const gO = MESURE.parOrientation(r.murs);
      if (gO.length) {
        let yo = y + 14;
        if (yo > 250) { doc.addPage(); yo = 20; }
        doc.setFontSize(11); doc.setTextColor(20);
        doc.text('Murs extérieurs par orientation', 14, yo);
        tableOrient(doc, gO, yo + 3, true);
      }
      if (r.toiture && r.toiture.pans.length && !r.toiture.terrasse) {
        let y2 = doc.lastAutoTable.finalY + 18;
        if (y2 > 250) { doc.addPage(); y2 = 20; }
        doc.setFontSize(11); doc.setTextColor(20);
        doc.text((r.toiture.mansart ? 'Toiture à la Mansart' : 'Pans de toiture') + ' - surface réelle totale : ' + nb(r.surfToiture, 1) + ' m²', 14, y2);
        const pans = r.toiture.mansart ? r.toiture.mansart.pans : r.toiture.pans;
        doc.autoTable({
          startY: y2 + 3,
          head: [['Pan', r.toiture.mansart ? 'Partie' : 'Orientation', 'Pente', 'Au sol', 'Surface réelle']],
          body: pans.map(p => [p.lettre, p.nom ? p.nom : p.orientation ? p.orientation.quatre + ' (' + p.orientation.degres + '°)' : 'Plat',
            Math.round(p.pente) + '°', nb(p.sol, 1) + ' m²', nb(p.reelle, 1) + ' m²']),
          styles: { fontSize: 9, cellPadding: 1.8 },
          headStyles: { fillColor: [15, 23, 42] },
          columnStyles: { 0: { halign: 'center', cellWidth: 14, textColor: 255, fontStyle: 'bold' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
          didDrawCell: d => {
            if (d.section !== 'body' || d.column.index !== 0) return;
            const p = pans[d.row.index], cx = d.cell.x + d.cell.width / 2, cy = d.cell.y + d.cell.height / 2;
            doc.setFillColor(...rgb(p.couleur)); doc.circle(cx, cy, 2.6, 'F');
            doc.setFontSize(7.5); doc.setTextColor(255); doc.setFont(undefined, 'bold');
            doc.text(p.lettre, cx, cy + 0.9, { align: 'center' }); doc.setFont(undefined, 'normal');
          },
          margin: { left: 14, right: 14 }
        });
        doc.setFontSize(7.5); doc.setTextColor(110);
        doc.text(doc.splitTextToSize(r.toiture.mansart ? 'Toit à la Mansart (immeuble haussmannien) : brisis et terrasson ajustés aux mesures LiDAR HD IGN ; le brisis, presque vertical, est mal vu par le laser. Surface réelle = surface au sol / cos(pente).' : 'Pans détectés dans le relief LiDAR HD IGN ; surfaces au sol couvrant toute l’emprise jusqu’au nu extérieur des murs (débords non compris). ' +
          'Orientation = sens de la descente du pan. Surface réelle = surface au sol / cos(pente).', 182), 14, doc.lastAutoTable.finalY + 5);
      }
      if ((bat.mesures || []).length) {
        let y3 = doc.lastAutoTable.finalY + 14;
        if (y3 > 255) { doc.addPage(); y3 = 20; }
        doc.setFontSize(11); doc.setTextColor(20);
        doc.text('Mesures manuelles', 14, y3);
        doc.autoTable({
          startY: y3 + 3, head: [['Nom', 'Vue', 'Valeur']],
          body: bat.mesures.map(m => [m.nom, m.vue === '3D' ? '3D' : 'Plan', texteM(m)]),
          styles: { fontSize: 9, cellPadding: 1.8 }, headStyles: { fillColor: [15, 23, 42] }, margin: { left: 14, right: 14 }
        });
      }
    });
    if (liste.length > 1) {
      const tousMurs = liste.flatMap(({ bat, r }) => r.murs.map(m => Object.assign({}, m, { etiquette: bat.nom + ' n°' + m.numero })));
      const gT = MESURE.parOrientation(tousMurs);
      if (gT.length) {
        doc.addPage();
        doc.setFontSize(16); doc.setTextColor(20); doc.text('Murs extérieurs par orientation (tous les bâtiments)', 14, 16);
        doc.setFontSize(9); doc.setTextColor(90);
        doc.text(doc.splitTextToSize('Tous les bâtiments : ' + liste.map(x => x.bat.nom).join(', '), 182), 14, 23);
        tableOrient(doc, gT, 30, false);
        doc.setFontSize(7.5); doc.setTextColor(110);
        doc.text(doc.splitTextToSize('Murs extérieurs = façades sur rue et sur cour. Pour un mur mitoyen dont le voisin est plus bas, seule la partie au-dessus du voisin est comptée (surface seulement).', 182), 14, doc.lastAutoTable.finalY + 5);
      }
    }
    doc.save('metres-facades_' + horodatage() + '.pdf');
  }

  return { excel, pdf };
})();
