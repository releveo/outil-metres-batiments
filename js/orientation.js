/* Panneau « Inclinaison / Orientation » façon Google Earth, partagé par la carte 2D et la vue 3D. */
const ORIENTATION = (() => {
  /* o = { conteneur, lire() -> {orientation, inclinaison}, ecrire(orientation, inclinaison), retablir(), inclinaisonMax } */
  function creer(o) {
    const p = document.createElement('div');
    p.className = 'panneau-orient';
    p.hidden = true;
    p.innerHTML =
      '<button class="po-fermer" title="Fermer" aria-label="Fermer">✕</button>' +
      '<label class="po-ligne"><span>Inclinaison</span><input type="range" class="po-incl" min="0" max="' + (o.inclinaisonMax || 60) + '" step="1"><b class="po-vi"></b></label>' +
      '<label class="po-ligne"><span>Orientation</span><input type="range" class="po-ori" min="0" max="359" step="1"><b class="po-vo"></b></label>' +
      '<button class="po-retablir">Rétablir l’orientation (nord en haut, vue du dessus)</button>';
    o.conteneur.appendChild(p);
    const incl = p.querySelector('.po-incl'), ori = p.querySelector('.po-ori');
    const vi = p.querySelector('.po-vi'), vo = p.querySelector('.po-vo');
    let glisse = false;
    const maj = () => {
      if (p.hidden) return;
      const v = o.lire();
      const a = Math.round(((v.orientation % 360) + 360) % 360) % 360, i = Math.round(v.inclinaison);
      if (!glisse) { ori.value = a; incl.value = i; }
      vo.textContent = a + '° ' + cap(a);
      vi.textContent = i === 0 ? 'dessus' : i + '°';
    };
    const envoyer = () => { o.ecrire(+ori.value, +incl.value); maj(); };
    [incl, ori].forEach(r => {
      r.oninput = envoyer;
      r.onpointerdown = () => { glisse = true; };
      r.onpointerup = r.onchange = () => { glisse = false; maj(); };
      r.onkeydown = e => e.stopPropagation(); // flèches : le curseur, pas la carte
    });
    p.querySelector('.po-fermer').onclick = () => { p.hidden = true; };
    p.querySelector('.po-retablir').onclick = () => { o.retablir(); setTimeout(maj, 50); setTimeout(maj, 400); };
    ['mousedown', 'dblclick', 'wheel', 'click', 'pointerdown', 'touchstart'].forEach(ev => p.addEventListener(ev, e => e.stopPropagation()));
    return {
      el: p,
      maj,
      basculer() { p.hidden = !p.hidden; maj(); },
      fermer() { p.hidden = true; }
    };
  }
  const cap = a => ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(a / 45) % 8];
  return { creer };
})();
