// Team Performance Report: Apps Script for the Google Sheet (Extensions → Apps Script).
// Run setupReport once; after that the UPDATE button pulls fresh numbers from the app
// for the From / To dates on the Dashboard tab. The report key stays in Script Properties.
const API_URL = 'https://admin.doctorfarmer.org/api/report-sheet/team-performance';
const KEY_PROP = 'REPORT_KEY';
const DASH = 'Dashboard';
const DAILY = 'Daily Report';
const FIRST_TABLE_ROW = 6;
const COLOR = { band: '#F8E4D9', head: '#E6C9CC', body: '#D9E4F5' };
const BUTTON_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAMQAAAA4CAYAAACi9lcJAAABHUlEQVR42u3cSwqAIBRAUVfRbtpbOy8CByIRiEpqR7jDPjw8gxAK4WVtx35KqxVKl6EJDBgEBQwSDNIbCgOREhSGIUUQBiElKAxBAkICQgJCAkICQpoPRL5aX1+7Sp/f+v61z+v9/r3nXzsvIIAAAggggAACCCCAqAXh/nNd76PahgUCCBsWCCBsWCCAsGGBAAIIIIAAAggggAACCAdz477/aCBGP4gDAggggAACCCCAAAKI3gP2Ue2jGggggAACCCCAAAIIIIAAAggggAACCCCAAAKIeX5UNtrB2dcHT6uB8JMBIIAAAggggAACCCCklQNCAkICQgJCAkICQmoA4l4GIUUMQEgZCCgEw8MyGMEAhWAIUAiG0mVo+huEC+b2Qu+YiTHtAAAAAElFTkSuQmCC';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('App Report')
    .addItem('Update now', 'updateReport')
    .addItem('Set up / change key', 'setupReport')
    .addToUi();
}

function setupReport() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.prompt('Report key', 'Paste the report key (starts with vsl_rpt_):', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  const key = answer.getResponseText().trim();
  if (key.indexOf('vsl_rpt_') !== 0) { ui.alert('That is not a report key. It starts with vsl_rpt_.'); return; }
  PropertiesService.getScriptProperties().setProperty(KEY_PROP, key);

  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone('Asia/Kolkata');
  const sheet = ss.getSheetByName(DASH) || ss.getSheets()[0].setName(DASH);
  sheet.setHiddenGridlines(true);
  [190, 130, 130, 130, 24].forEach(function (w, i) { sheet.setColumnWidth(i + 1, w); });

  sheet.getRange('A1:D1').merge().setValue('TEAM PERFORMANCE').setFontWeight('bold').setFontSize(14)
    .setHorizontalAlignment('center').setBackground(COLOR.band);
  sheet.getRange('A3').setValue('FROM DATE').setFontWeight('bold');
  sheet.getRange('C3').setValue('TO DATE').setFontWeight('bold').setHorizontalAlignment('right');
  const rule = SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false)
    .setHelpText('Double-click to pick a date').build();
  const dates = [sheet.getRange('B3'), sheet.getRange('D3')];
  const today = new Date();
  const defaults = [new Date(today.getFullYear(), today.getMonth(), 1), today];
  dates.forEach(function (cell, i) {
    if (!cell.getValue()) cell.setValue(defaults[i]);
    cell.setDataValidation(rule).setNumberFormat('dd-mmm-yyyy').setBackground('#FFF8DC').setBorder(true, true, true, true, false, false);
  });
  sheet.getRange('A4:D4').merge().setFontColor('#666666').setFontSize(9);

  sheet.getImages().forEach(function (image) { image.remove(); });
  const png = Utilities.newBlob(Utilities.base64Decode(BUTTON_PNG), 'image/png', 'update.png');
  sheet.insertImage(png, 6, 2).assignScript('updateReport');
  updateReport();
}

function updateReport() {
  const ui = SpreadsheetApp.getUi();
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(1000)) { ui.alert('An update is already running. Try again in a moment.'); return; }
  try {
    const ss = SpreadsheetApp.getActive();
    const sheet = ss.getSheetByName(DASH);
    const key = PropertiesService.getScriptProperties().getProperty(KEY_PROP);
    if (!sheet || !key) { ui.alert('Run App Report → Set up / change key first.'); return; }
    const from = sheet.getRange('B3').getValue();
    const to = sheet.getRange('D3').getValue();
    if (!(from instanceof Date) || !(to instanceof Date)) { ui.alert('Pick both the From date and the To date.'); return; }
    if (from > to) { ui.alert('The From date is after the To date.'); return; }
    ss.toast('Getting the latest numbers from the app…', 'Updating', 30);

    const tz = ss.getSpreadsheetTimeZone();
    const ymd = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
    const res = UrlFetchApp.fetch(API_URL + '?from=' + ymd(from) + '&to=' + ymd(to), {
      headers: { 'X-API-Key': key }, muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    if (code !== 200) {
      ui.alert(code === 401 ? 'The app refused the report key. Set it again from the App Report menu.' : 'The app could not send the report (error ' + code + '). Nothing was changed.');
      return;
    }
    const data = JSON.parse(res.getContentText());
    drawDashboard(sheet, data);
    drawDaily(ss, data);
    sheet.getRange('A4').setValue('Last updated: ' + Utilities.formatDate(new Date(), tz, 'dd MMM yyyy, hh:mm a'));
    ss.toast('Report is up to date.', 'Done', 4);
  } finally {
    lock.releaseLock();
  }
}

// null = no denominator, shown as a dash like the old manual report.
function pct(v) { return v === null ? '—' : v; }

function drawDashboard(sheet, data) {
  const rest = sheet.getMaxRows() - FIRST_TABLE_ROW + 1;
  sheet.getRange(FIRST_TABLE_ROW, 1, rest, 4).breakApart().clear();
  const nextRow = drawBlock(sheet, FIRST_TABLE_ROW, 'APPOINTMENT SETTER', 'Lead to consultation targets: Senior 80% / Junior 60%',
    ['NAME', 'TOTAL LEADS', 'CONSULTATIONS', 'EFFICIENCY'],
    data.setters.map(function (r) { return [r.name, r.totalLeads, r.consultations, pct(r.efficiency)]; }));
  drawBlock(sheet, nextRow + 2, 'HEALTH COACH', 'Consultation to conversion targets: Senior 50% / Junior 40%',
    ['NAME', 'CONSULTATIONS', 'CONVERSIONS', 'EFFICIENCY'],
    data.coaches.map(function (r) { return [r.name, r.consultations, r.conversions, pct(r.efficiency)]; }));
}

// Returns the row after the block.
function drawBlock(sheet, top, title, subtitle, headers, rows) {
  sheet.getRange(top, 1, 1, 4).merge().setValue(title).setFontWeight('bold').setHorizontalAlignment('center').setBackground(COLOR.band);
  sheet.getRange(top + 1, 1, 1, 4).merge().setValue(subtitle).setBackground(COLOR.band);
  sheet.getRange(top + 2, 1, 1, 4).setValues([headers]).setFontWeight('bold').setHorizontalAlignment('center').setBackground(COLOR.head);
  if (rows.length) {
    const body = sheet.getRange(top + 3, 1, rows.length, 4).setValues(rows).setBackground(COLOR.body);
    body.offset(0, 1, rows.length, 3).setHorizontalAlignment('right');
    body.offset(0, 3, rows.length, 1).setNumberFormat('0.00%');
  }
  return top + 3 + rows.length;
}

function drawDaily(ss, data) {
  const sheet = ss.getSheetByName(DAILY) || ss.insertSheet(DAILY);
  sheet.clear();
  sheet.setHiddenGridlines(true);
  sheet.getRange('A1').setValue('Day by day: ' + data.from + ' to ' + data.to).setFontWeight('bold');
  drawDailyTable(sheet, 1, 'APPOINTMENT SETTER', ['DATE', 'NAME', 'TOTAL LEADS', 'CONSULTATIONS', 'EFFICIENCY'],
    data.daily.setters.map(function (r) { return [r.date, r.name, r.totalLeads, r.consultations, pct(r.efficiency)]; }));
  drawDailyTable(sheet, 7, 'HEALTH COACH', ['DATE', 'NAME', 'CONSULTATIONS', 'CONVERSIONS', 'EFFICIENCY'],
    data.daily.coaches.map(function (r) { return [r.date, r.name, r.consultations, r.conversions, pct(r.efficiency)]; }));
  sheet.setFrozenRows(4);
}

function drawDailyTable(sheet, col, title, headers, rows) {
  sheet.getRange(3, col, 1, 5).merge().setValue(title).setFontWeight('bold').setHorizontalAlignment('center').setBackground(COLOR.band);
  sheet.getRange(4, col, 1, 5).setValues([headers]).setFontWeight('bold').setHorizontalAlignment('center').setBackground(COLOR.head);
  [95, 170, 110, 120, 95].forEach(function (w, i) { sheet.setColumnWidth(col + i, w); });
  if (!rows.length) return;
  // Dates stay text so the sheet cannot re-read them in another format.
  sheet.getRange(5, col, rows.length, 1).setNumberFormat('@');
  sheet.getRange(5, col, rows.length, 5).setValues(rows).setBackground(COLOR.body);
  sheet.getRange(5, col + 2, rows.length, 3).setHorizontalAlignment('right');
  sheet.getRange(5, col + 4, rows.length, 1).setNumberFormat('0.00%');
}
