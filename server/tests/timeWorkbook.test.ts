import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildTimeWorkbook, type PayrollRow } from '../src/services/timeWorkbook';

const shift: PayrollRow = {
  userId: 'a', name: 'Jamie Test', email: 'a@example.com', project: 'Site A',
  startAt: '2026-10-10T07:00:00.000Z', endAt: '2026-10-10T16:00:00.000Z',
  breakMinutes: 60, paidMinutes: 480, rateCents: 2055, amountCents: 16440, source: 'clock',
  approvedBy: 'Supervisor', approvedAt: '2026-10-26T09:00:00.000Z',
};

async function load(rows: PayrollRow[]) {
  const buffer = await buildTimeWorkbook('2026-10', rows);
  const workbook = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(buffer).buffer);
  return { summary: workbook.getWorksheet('Summary')!, details: workbook.getWorksheet('Shifts')! };
}

describe('monthly payroll workbook', () => {
  it('groups by account even with matching names and totals approved cents across rate changes', async () => {
    const { summary, details } = await load([
      { ...shift, userId: 'b', email: 'b@example.com' },
      { ...shift, startAt: '2026-10-12T07:00:00Z', endAt: '2026-10-12T12:15:00Z',
        paidMinutes: 255, rateCents: 2101, amountCents: 8929, source: 'manual' },
      shift,
    ]);
    expect(summary.getCell('A1').text).toContain('2026-10');
    const values = (line: number) => Array.from({ length: 7 }, (_, i) => summary.getCell(line, i + 1).value);
    expect(values(4)).toEqual([shift.name, shift.email, 2, 120, 735, 12.25, 253.69]);
    expect(values(5)).toEqual([shift.name, 'b@example.com', 1, 60, 480, 8, 164.4]);
    expect(values(6)).toEqual(['All employees', '', 3, 180, 1215, 20.25, 418.09]);
    expect(summary.getCell('G6').numFmt).toContain('€');
    expect(details.getCell('I5').value).toBe(21.01);
    expect(details.getCell('J5').value).toBe(89.29);
    expect(details.getCell('J5').numFmt).toContain('€');
    expect(details.getCell('K5').value).toBe('manual');
  });

  it('distinguishes repeated Berlin wall times at the end of summer time', async () => {
    const { details } = await load([{ ...shift, startAt: '2026-10-25T00:15:00Z', endAt: '2026-10-25T01:15:00Z',
      paidMinutes: 0, amountCents: 0 }]);
    const wallTime = new Date('2026-10-25T02:15:00Z');
    expect(details.getCell('D4').value).toEqual(wallTime);
    expect(details.getCell('E4').value).toEqual(wallTime);
    expect(details.getCell('D4').numFmt).not.toEqual(details.getCell('E4').numFmt);
    expect(details.getCell('M4').value).toEqual(new Date('2026-10-26T10:00:00Z'));
  });

  it('writes user-supplied values as literal strings, including formula-like input', async () => {
    const name = '=1+2';
    const project = '=HYPERLINK("https://example.com","Click")';
    const { summary, details } = await load([{ ...shift, name, project, approvedBy: '+42', source: 'assistant' }]);
    expect(summary.getCell('A4').value).toBe(name);
    expect(details.getCell('C4').value).toBe(project);
    expect(details.getCell('C4').type).toBe(ExcelJS.ValueType.String);
    expect(details.getCell('C4').hyperlink).toBeUndefined();
    expect(details.getCell('K4').value).toBe('assistant');
    expect(details.getCell('L4').value).toBe('+42');
  });

  it('keeps headers and a zero total for an empty month', async () => {
    const { summary, details } = await load([]);
    expect(summary.getCell('A2').text).toContain('No approved shifts');
    expect(summary.getCell('G4').value).toBe(0);
    expect(details.rowCount).toBe(3);
    expect(details.getCell('C3').text).toContain('Project');
  });
});
