'use strict';
// Záložka „Dochádzka“: druhy odchodov na kiosku a ich kódy v mzdovom systéme (iba admin).

async function attDepartures(box) {
  const o = await api('/api/attendance/departures');
  const status = (d) => (d.fixed ? 'vždy na kiosku' : d.active ? 'na kiosku' : '<span class="muted">skrytý</span>');
  box.innerHTML = `<h2 class="block-sm">Druhy odchodov na kiosku</h2>
    <p class="small muted">Kto je v práci, vidí na tablete všetky používané odchody. Druh času určuje, či treba schválenie alebo doklad. Odchod, ktorý už niekto použil, sa pri zmazaní iba skryje.</p>
    <div class="table-wrap"><table><thead><tr><th>Poradie</th><th>Názov na tlačidle</th><th>Druh času</th><th>Kód pre mzdy</th><th>Stav</th><th></th></tr></thead><tbody>
      ${o.departures.map((d) => `<tr><td>${d.sort}</td><td>${h(d.name)}</td><td>${h(d.kind || '—')}</td><td class="mono">${h(d.pay_code || '—')}</td><td>${status(d)}</td>
        <td><div class="chips"><button class="btn btn-ghost btn-sm" type="button" data-dep-edit="${h(d.key)}">Upraviť</button>
        ${d.fixed || (d.used && !d.active) ? '' : `<button class="btn btn-ghost btn-sm" type="button" data-dep-del="${h(d.key)}">${d.used ? 'Skryť' : 'Zmazať'}</button>`}</div></td></tr>`).join('')}
    </tbody></table></div>
    <p><button class="btn btn-primary btn-sm" type="button" id="att-dep-new">Nový odchod</button></p><div id="att-dep-form"></div>`;

  const reload = () => attDepartures(box);
  const find = (key) => o.departures.find((d) => d.key === key);
  $('#att-dep-new').onclick = () => attDepartureForm(null, o.kinds, reload);
  box.querySelectorAll('[data-dep-edit]').forEach((b) => { b.onclick = () => attDepartureForm(find(b.dataset.depEdit), o.kinds, reload); });
  box.querySelectorAll('[data-dep-del]').forEach((b) => {
    b.onclick = guard(async () => {
      const d = find(b.dataset.depDel);
      if (!confirm(d.used ? `Skryť odchod „${d.name}“? Staré záznamy ostanú.` : `Zmazať odchod „${d.name}“?`)) return;
      const r = await api(`/api/attendance/departures/${d.key}`, { method: 'DELETE' });
      toast(r.removed ? 'Odchod je zmazaný.' : 'Odchod je skrytý, staré záznamy ostali.'); reload();
    });
  });
}

function attDepartureForm(d, kinds, done) {
  const box = $('#att-dep-form');
  const options = d?.kind_id && !kinds.some((k) => k.id === d.kind_id) ? [{ id: d.kind_id, name: d.kind }, ...kinds] : kinds;
  box.innerHTML = `<form class="panel stack block-sm" id="att-dep-f" novalidate><h3>${d ? 'Upraviť odchod' : 'Nový odchod'}</h3>
    <div class="form-grid"><div class="field"><label for="att-dep-name">Názov na tlačidle</label><input id="att-dep-name" maxlength="40" required value="${h(d?.name || '')}"></div>
    ${d?.fixed ? '' : `<div class="field"><label for="att-dep-kind">Druh času</label><select id="att-dep-kind" required><option value="">— vyberte —</option>
      ${options.map((k) => `<option value="${k.id}" ${k.id === d?.kind_id ? 'selected' : ''}>${h(k.name)}</option>`).join('')}</select></div>`}
    <div class="field"><label for="att-dep-code">Kód pre mzdy</label><input id="att-dep-code" maxlength="20" value="${h(d?.pay_code || '')}" placeholder="podľa mzdového systému"></div>
    <div class="field"><label for="att-dep-sort">Poradie</label><input type="number" id="att-dep-sort" min="0" max="999" value="${d?.sort ?? 50}"></div></div>
    ${d?.fixed ? '<p class="small muted">Tento odchod je vždy na kiosku, závisí od neho výpočet odpracovaného času.</p>' : `<label class="check"><input type="checkbox" id="att-dep-active" ${!d || d.active ? 'checked' : ''}> Zobraziť na kiosku</label>`}
    <div class="chips"><button class="btn btn-primary btn-sm">Uložiť</button><button class="btn btn-ghost btn-sm" type="button" id="att-dep-cancel">Zrušiť</button></div></form>`;
  $('#att-dep-cancel').onclick = () => { box.innerHTML = ''; };
  $('#att-dep-f').onsubmit = guard(async () => {
    const body = { name: $('#att-dep-name').value, pay_code: $('#att-dep-code').value, sort: $('#att-dep-sort').value };
    if (!d?.fixed) { body.kind_id = Number($('#att-dep-kind').value); body.active = $('#att-dep-active').checked; }
    await api(d ? `/api/attendance/departures/${d.key}` : '/api/attendance/departures', { method: d ? 'PUT' : 'POST', body });
    toast('Odchod je uložený.'); done();
  });
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
