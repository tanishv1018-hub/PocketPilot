import { captureExcelContext } from './app.js';
import { createExcelWorkbook, excelFilename } from './excel-report.js';

const dialog = document.getElementById('excelDialog');
const form = document.getElementById('excelForm');
const period = document.getElementById('excelScope');
const range = document.getElementById('excelRange');
const start = document.getElementById('excelStart');
const end = document.getElementById('excelEnd');
const submit = document.getElementById('excelSubmit');
const feedback = document.getElementById('excelFeedback');
let library;
let busy = false;
let context;

function loadExcel() {
  if (!library) {
    library = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('vendor/exceljs.min.js', import.meta.url).href;
      script.onload = () => {
        if (globalThis.ExcelJS?.Workbook) resolve(globalThis.ExcelJS);
        else reject(new Error('The Excel exporter could not start.'));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error('The Excel exporter could not load. Open PocketPilot online once and try again.'));
      };
      document.head.appendChild(script);
    }).catch((error) => { library = undefined; throw error; });
  }
  return library;
}

function updateRange() {
  range.hidden = period.value !== 'range';
  start.required = end.required = !range.hidden;
}

function openExport(selection) {
  if (busy) return;
  feedback.textContent = '';
  context = undefined;
  try { context = captureExcelContext(selection); }
  catch (error) { feedback.textContent = error.message; }
  period.value = 'all';
  updateRange();
  dialog.showModal();
}
document.getElementById('excelOpen').addEventListener('click', () => openExport());
document.addEventListener('pocketpilot:export', (event) => openExport(event.detail));
document.getElementById('excelClose').addEventListener('click', () => dialog.close());
period.addEventListener('change', updateRange);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = submit.disabled = true;
  feedback.textContent = 'Preparing workbook…';
  try {
    if (!context) throw Error('The selected book could not be read.');
    const { ledger, today, mode, isCurrent, archiveDate, filters, filterLabel } = context;
    const options = { scope: period.value, start: start.value, end: end.value, today, mode, archiveDate, filters, filterLabel };
    const ExcelJS = await loadExcel();
    if (!isCurrent() || !dialog.open) throw new Error('Export cancelled. Reopen the report in the current workspace.');
    const workbook = createExcelWorkbook(ExcelJS, ledger, options);
    const data = await workbook.xlsx.writeBuffer();
    if (!isCurrent() || !dialog.open) throw new Error('Export cancelled. Reopen the report in the current workspace.');
    const blob = new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = excelFilename(options.scope, options.mode, options);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    feedback.textContent = 'Excel report downloaded.';
  } catch (error) {
    feedback.textContent = error.message || 'The Excel report could not be created.';
  } finally {
    busy = submit.disabled = false;
  }
});
