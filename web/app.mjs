import { analyze, inspect, MAX_BYTES } from '../src/analyze.mjs';
import { demo } from '../fixtures/demo.mjs';

const $ = id => document.getElementById(id);
const sample = demo.map(event => JSON.stringify(event)).join('\n');
const fmt = n => n.toLocaleString('en-US');
const percentage = ratio => (ratio * 100).toFixed(3).replace(/\.?0+$/, '') + '%';
let source;
let csv;
let selection = 0;

function showMessage(message) {
  $('warning').textContent = message;
  $('warning').hidden = !message;
  $('download').disabled = !!message;
  $('results').hidden = !!message;
}

function configure(text, filename = '') {
  source = text;
  $('filename').textContent = filename || 'Sample stream';
  $('reset').hidden = !filename;
  const keys = inspect(text);
  function mapColumn(id, names, fallback) {
    const match = names.find(name => keys.includes(name));
    const options = keys.map(key => new Option(key, key));
    if (fallback === '') options.unshift(new Option('Single stream', ''));
    $(id).replaceChildren(...options);
    $(id).value = match ?? fallback;
  }
  mapColumn('idKey', ['id', 'event_id', 'eventId', 'click_id'], keys[0]);
  mapColumn('timeKey', ['time', 'event_time', 'timestamp', 'ts'], keys[1]);
  mapColumn('partitionKey', ['partition', 'partition_id'], '');
  const first = JSON.parse(text.split('\n').find(line => line.trim()));
  const time = first[$('timeKey').value];
  $('unit').value = /T\d\d:/.test(time) ? 'iso' : Number(time) >= 1e12 ? 'milliseconds' : 'seconds';
  calculate();
}

function calculate() {
  try {
    if (!$('form').reportValidity()) return;
    const choices = $('choices').value.split(',').map(s => s.trim());
    if (choices.some(s => !/^\d+$/.test(s))) throw Error('Use whole seconds separated by commas.');
    const target = Math.round($('target').valueAsNumber * 100);
    const options = {
      idKey: $('idKey').value, timeKey: $('timeKey').value,
      partitionKey: $('partitionKey').value, unit: $('unit').value,
      windowSize: $('windowSize').valueAsNumber, disorder: $('disorder').valueAsNumber,
      choices: choices.map(Number),
    };
    const report = analyze(source, options);
    const { rows, unique, records, partitions } = report;
    const best = rows.find(row => row.kept * 10000 >= target * unique);
    const row = best ?? rows.reduce((a, b) => a.kept >= b.kept ? a : b);
    $('stream').textContent = [fmt(records) + ' records', fmt(unique) + ' unique IDs',
      partitions.length + (partitions.length === 1 ? ' partition' : ' partitions')].join(' · ');
    $('suggestion').textContent = best ? 'Shortest match' : 'Best tested';
    $('choice').textContent = row.seconds + ' s';
    $('coverage').textContent = percentage(row.coverage);
    $('peak').textContent = fmt(row.peakIds);
    const previous = rows[rows.indexOf(row) - 1];
    let message = best ? 'The shortest tested period meeting your ' + target / 100 + '% target keeps ' +
      fmt(row.kept) + ' of ' + fmt(unique) + ' unique events.' : 'No tested period meets the target. Try longer correction periods.';
    if (best && previous) {
      const delta = row.kept - previous.kept;
      message += ' At ' + previous.seconds + ' s you would lose ' + fmt(delta) + ' more event' + (delta === 1 ? '.' : 's.');
    }
    $('insight').textContent = message;
    $('rows').replaceChildren(...rows.map(r => {
      const tr = document.createElement('tr');
      if (r === row) tr.className = 'chosen';
      tr.insertCell().textContent = r.seconds + ' s';
      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('progress');
      fill.setAttribute('aria-label', 'Coverage at ' + r.seconds + ' seconds');
      fill.value = r.coverage;
      const label = document.createElement('span');
      label.textContent = percentage(r.coverage);
      bar.append(fill, label);
      tr.insertCell().append(bar);
      for (const n of [r.missed, r.corrections, r.peakIds]) tr.insertCell().textContent = fmt(n);
      return tr;
    }));
    const columns = ['seconds','kept','corrections','tooLate','duplicates','conflicts','peakIds','missed','coverage'];
    csv = ['windowSeconds,disorderSeconds,targetPercent,uniqueIds,' + columns.join(','),
      ...rows.map(r => [options.windowSize, options.disorder, target / 100, unique,
        ...columns.map(key => r[key])].join(','))].join('\r\n') + '\r\n';
    showMessage('');
  } catch (error) {
    showMessage(error.message);
  }
}

async function openFile(file) {
  if (!file) return;
  const current = ++selection;
  $('reset').hidden = false;
  $('run').disabled = true;
  source = '';
  $('filename').textContent = file.name;
  showMessage('Reading file…');
  try {
    if (file.size > MAX_BYTES) throw Error('Choose a sample of at most 2 MiB.');
    const bytes = await file.arrayBuffer();
    if (current !== selection) return;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    configure(text, file.name);
    $('run').disabled = false;
  } catch (error) {
    if (current === selection) showMessage(error.message);
  }
}

$('file').onchange = event => {
  openFile(event.target.files[0]);
  event.target.value = '';
};
$('drop').ondragover = event => {
  event.preventDefault();
  $('drop').classList.add('over');
};
$('drop').ondragleave = () => $('drop').classList.remove('over');
$('drop').ondrop = event => {
  event.preventDefault();
  $('drop').classList.remove('over');
  openFile(event.dataTransfer.files[0]);
};
$('reset').onclick = () => {
  selection++;
  $('form').reset();
  $('run').disabled = false;
  configure(sample);
};
$('form').oninput = () => {
  if (!$('run').disabled) showMessage('Settings changed. Run analysis to refresh the report.');
};
$('form').onsubmit = event => {
  event.preventDefault();
  calculate();
  if (!$('results').hidden && window.innerWidth <= 840) $('results').scrollIntoView();
};
$('download').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = 'lateframe.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
configure(sample);
