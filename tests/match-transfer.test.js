const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');
const transfer = html.slice(html.indexOf('const MATCH_TEXT_FIELDS'), html.indexOf('function showAuthPanel()'));
const notes = html.slice(html.indexOf('function onMatchChange()'), html.indexOf('function persistMatch()'));

function setup(){
  const elements = {};
  const alerts = [];
  let saved = 0;
  let readOnly = false;
  let confirmation = true;
  class FileReader {
    readAsText(file){ this.result = file.contents; this.onload(); }
  }
  const context = vm.createContext({
    roster: [{ id: 1, nome: 'ROSSI' }, { id: 2, nome: 'BIANCHI' }],
    staffRoster: [{ id: 3, nome: 'ALLENATORE' }],
    team: { nome: 'CAMPOLONGO' },
    match: {
      tipo: 'Campionato', ora: '15:00', orarioConvocazione: '14:15', luogo: 'TRASFERTA',
      ritrovo: 'Campo ospite', noteBacheca: 'Nota personalizzata', noteBachecaManuale: true,
      rows: [{ type: 'player', id: 1 }, { type: 'blank' }, { type: 'player', id: 2 }],
      capitanoId: '1', vcapId: '2', staffAllenatore: '3',
      staffDirigente: null, staffDirigente2: null, staffMedico: null, staffAllenatore2: null, staffMassaggiatore: null,
      rosterFilters: { search: 'rossi' }
    },
    document: { getElementById: id => elements[id] ||= { value: '' } },
    FileReader, alert: message => alerts.push(message), confirm: () => confirmation,
    isReadOnly: () => readOnly, READ_ONLY_MESSAGE: 'sola lettura',
    defaultMatch: () => ({ rows: [], rosterFilters: {}, ospitante: 'CAMPOLONGO' }),
    persistMatch: () => saved++, populateMatchFields: () => {}, renderAll: () => {},
    renderPrint: () => {}, renderBacheca: () => {}, closeSettingsMenu: () => {},
    minusMinutes: time => time === '15:00' ? '14:15' : ''
  });
  vm.runInContext(transfer + notes, context);
  return { context, elements, alerts, get saved(){ return saved; },
    setReadOnly: value => { readOnly = value; }, setConfirmation: value => { confirmation = value; } };
}
const json = value => JSON.parse(JSON.stringify(value));

test('esporta e ripristina solo la gara, mantenendo le anagrafiche e i filtri', () => {
  const env = setup();
  const { context: c } = env;
  const exported = json(c.matchExportData());
  assert.deepEqual(Object.keys(exported).sort(), ['app', 'payload', 'references', 'type', 'version']);
  assert.equal(exported.payload.rosterFilters, undefined);
  assert.equal(exported.payload.roster, undefined);
  assert.deepEqual(exported.references.players, [{ id: 1, nome: 'ROSSI' }, { id: 2, nome: 'BIANCHI' }]);
  const before = json({ roster: c.roster, staff: c.staffRoster, team: c.team });
  c.match.rows = [];
  const input = { files: [{ contents: JSON.stringify(exported) }], value: 'file' };
  c.uploadMatchFile(input);
  assert.equal(input.value, '');
  assert.deepEqual(json(c.match.rows), exported.payload.rows);
  assert.equal(c.match.noteBacheca, 'Nota personalizzata');
  assert.equal(c.match.noteBachecaManuale, true);
  assert.equal(c.match.rosterFilters.search, 'rossi');
  assert.deepEqual(json({ roster: c.roster, staff: c.staffRoster, team: c.team }), before);
  assert.equal(env.saved, 1);
});

test('rifiuta file errati, anagrafiche diverse e sessioni in sola lettura senza cambiare la gara', () => {
  const env = setup();
  const { context: c } = env;
  const original = json(c.match);
  const data = json(c.matchExportData());
  const attempt = contents => c.uploadMatchFile({ files: [{ contents }], value: 'file' });
  attempt('{');
  attempt(JSON.stringify({ payload: { roster: [] } }));
  const badRows = structuredClone(data);
  badRows.payload.rows[0].id = 999;
  attempt(JSON.stringify(badRows));
  const badTime = structuredClone(data);
  badTime.payload.ora = 'not a time';
  attempt(JSON.stringify(badTime));
  c.roster[0].nome = 'ALTRO GIOCATORE';
  attempt(JSON.stringify(data));
  assert.match(env.alerts.at(-1), /non corrisponde/);
  c.roster[0].nome = 'ROSSI';
  env.setReadOnly(true);
  attempt(JSON.stringify(data));
  assert.equal(env.alerts.at(-1), 'sola lettura');
  env.setReadOnly(false);
  env.setConfirmation(false);
  attempt(JSON.stringify(data));
  assert.deepEqual(json(c.match), original);
  assert.equal(env.saved, 0);
});

test('la nota automatica usa il ritrovo e conserva le modifiche manuali', () => {
  const { context: c, elements } = setup();
  assert.match(c.buildBachecaNote(), /^ENTRO LE ORE 14:15 C\/O CAMPO OSPITE/);
  c.match.orarioConvocazione = '';
  c.match.ora = '';
  assert.match(c.buildBachecaNote(), /^RITROVO C\/O CAMPO OSPITE \(ORARIO DA CONFERMARE\)/);
  c.match.ritrovo = '';
  assert.match(c.buildBachecaNote(), /^RITROVO DA CONFERMARE/);
  c.match.ora = '15:00';
  c.match.luogo = 'CAMPO OSPITE';
  c.match.ritrovo = 'Campolongo';
  c.match.noteBacheca = c.buildLegacyBachecaNote();
  c.match.noteBachecaManuale = true;
  assert.equal(c.ensureBachecaNote(), false);
  elements.g_noteBacheca = { value: 'Ritrovo a Campolongo' };
  c.onBachecaNoteChange();
  assert.equal(c.match.noteBachecaManuale, true);
  c.match.ritrovo = 'Altro campo';
  assert.equal(c.ensureBachecaNote(), false);
  assert.equal(c.match.noteBacheca, 'Ritrovo a Campolongo');
  c.match.noteBachecaManuale = false;
  c.match.noteBacheca = c.buildLegacyBachecaNote();
  assert.equal(c.ensureBachecaNote(), true);
  assert.match(c.match.noteBacheca, /C\/O ALTRO CAMPO/);
});

test('cambiare il ritrovo aggiorna la nota automatica ma non quella manuale', () => {
  const { context: c, elements } = setup();
  for(const [id, value] of Object.entries({
    g_tipo: 'Campionato', g_denom: '', g_girone: '', g_giornata: '', g_assegnaNumeri: 'SI',
    g_ospitante: 'AVVERSARI', g_ospite: 'CAMPOLONGO', g_data: '', g_ora: '15:00',
    g_orarioConvocazione: '14:15', g_luogo: 'TRASFERTA', g_ritrovo: 'Campo avversario',
    g_noteBacheca: ''
  })) elements[id] = { value };
  c.match.noteBachecaManuale = false;
  c.match.noteBacheca = c.buildBachecaNote();
  c.onMatchChange();
  assert.match(c.match.noteBacheca, /C\/O CAMPO AVVERSARIO/);
  elements.g_noteBacheca.value = 'Ritrovo a Campolongo';
  c.onBachecaNoteChange();
  elements.g_ritrovo.value = 'Altro campo';
  c.onMatchChange();
  assert.equal(c.match.noteBacheca, 'Ritrovo a Campolongo');
});
