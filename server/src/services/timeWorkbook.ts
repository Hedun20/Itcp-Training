import ExcelJS from 'exceljs';

export interface PayrollRow {
  userId: string;
  name: string;
  email: string;
  project: string;
  startAt: string;
  endAt: string;
  breakMinutes: number;
  paidMinutes: number;
  rateCents: number;
  amountCents: number;
  source: 'clock' | 'manual' | 'assistant' | 'schedule';
  approvedBy: string;
  approvedAt: string;
}

const berlin = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin', timeZoneName: 'short', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function setTimestamp(cell: ExcelJS.Cell, iso: string) {
  // Excel timestamps have no zone. Preserve local wall time and label repeated DST hours.
  const p = Object.fromEntries(berlin.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  cell.value = new Date(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
  cell.numFmt = `yyyy-mm-dd hh:mm:ss "${p.timeZoneName}"`;
}

const euro = '#,##0.00 "€"';
const hours = '#,##0.0000';
const minutes = '#,##0';
type Column = [title: string, width: number, format?: string];
const identity: Column[] = [['Employee', 26], ['Email', 36]];
const duration: Column[] = [['Break (min)', 15, minutes], ['Paid (min)', 15, minutes], ['Paid hours', 16, hours]];

function styleRow(row: ExcelJS.Row, background: string, color: string, size = 10, bold = true) {
  row.height = size + 12;
  row.font = { name: 'Calibri', size, bold, color: { argb: color } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: background } };
  row.alignment = { vertical: 'middle', indent: 1 };
}

function createSheet(book: ExcelJS.Workbook, name: string, title: string, note: string, columns: Column[]) {
  const sheet = book.addWorksheet(name, {
    properties: { tabColor: { argb: 'FFFF1493' } },
    views: [{ state: 'frozen', ySplit: 3, showGridLines: false }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:3' },
  });
  sheet.columns = columns.map(([, width, numFmt]) => ({ width, style: numFmt ? { numFmt } : {} }));
  sheet.mergeCells(1, 1, 1, columns.length);
  sheet.mergeCells(2, 1, 2, columns.length);
  sheet.getCell('A1').value = `ITCP Europe   /   ${title}`;
  sheet.getCell('A2').value = note;
  styleRow(sheet.getRow(1), 'FF19121B', 'FFFFFFFF', 14);
  styleRow(sheet.getRow(2), 'FFF6F0F7', 'FF564859', 10, false);
  styleRow(sheet.addRow(columns.map(([heading]) => heading)), 'FF593888', 'FFFFFFFF');
  return sheet;
}

function addLine(sheet: ExcelJS.Worksheet, values: (string | number | null)[]) {
  // Plain strings are literal XLSX values, including names and projects starting with '='.
  const row = sheet.addRow(values);
  styleRow(row, row.number % 2 ? 'FFF9F6FA' : 'FFFFFFFF', 'FF19121B', 10, false);
  return row;
}

function enableFilter(sheet: ExcelJS.Worksheet) {
  if (sheet.rowCount > 3) {
    sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: sheet.rowCount, column: sheet.columnCount } };
  }
}

function totals(name: string, email: string, rows: PayrollRow[]) {
  let breaks = 0;
  let paid = 0;
  let cents = 0;
  for (const shift of rows) {
    breaks += shift.breakMinutes;
    paid += shift.paidMinutes;
    cents += shift.amountCents;
  }
  // Sum approved cents, never reprice historical shifts at the employee's latest rate.
  return [name, email, rows.length, breaks, paid, paid / 60, cents / 100];
}

export async function buildTimeWorkbook(month: string, rows: PayrollRow[]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = 'ITCP Training';
  const summary = createSheet(book, 'Summary', `Monthly payroll   /   ${month}`,
    rows.length ? 'Approved shifts only. Amounts include the recorded break deduction.' : 'No approved shifts this month.',
    [...identity, ['Shifts', 12], ...duration, ['Amount', 20, euro]]);
  const details = createSheet(book, 'Shifts', `Approved shifts   /   ${month}`,
    'Times are shown in Europe/Berlin. Paid minutes reflect elapsed time, including clock changes.',
    [...identity, ['Project / location', 30], ['Start', 31], ['End', 31], ...duration,
      ['Rate per hour', 19, euro], ['Amount', 18, euro], ['Source', 16], ['Approved by', 26], ['Approved at', 31]]);

  const groups = new Map<string, PayrollRow[]>();
  const ordered = [...rows].sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId)
    || a.startAt.localeCompare(b.startAt));
  for (const shift of ordered) {
    const group = groups.get(shift.userId) ?? [];
    group.push(shift);
    groups.set(shift.userId, group);
    const row = addLine(details, [shift.name, shift.email, shift.project, null, null,
      shift.breakMinutes, shift.paidMinutes, shift.paidMinutes / 60, shift.rateCents / 100,
      shift.amountCents / 100, shift.source, shift.approvedBy, null]);
    setTimestamp(row.getCell(4), shift.startAt);
    setTimestamp(row.getCell(5), shift.endAt);
    setTimestamp(row.getCell(13), shift.approvedAt);
  }
  for (const group of groups.values()) {
    const first = group[0]!;
    addLine(summary, totals(first.name, first.email, group));
  }
  enableFilter(details);
  enableFilter(summary);
  styleRow(summary.addRow(totals('All employees', '', rows)), 'FFE3F7EC', 'FF135640', 11);
  return Buffer.from(await book.xlsx.writeBuffer());
}
