import * as XLSX from 'xlsx';
import { Workbook } from 'exceljs';

export interface ExcelRow {
  date?: string | number;
  type?: string; // 'Credit' or 'Debit'
  site?: string; // site code
  head?: string; // expense head
  job?: string; // job code
  poWoNo?: string;
  mode?: string; // payment mode
  description?: string;
  received?: number;
  spent?: number;
  remarks?: string;
}

/**
 * Parse an Excel file and extract petty cash entries.
 * Accepts both formats: separate Received/Spent columns or Combined column.
 */
export async function parseExcelFile(file: File): Promise<ExcelRow[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<ExcelRow>(sheet, { raw: false, defval: '' });

  return rows
    .filter(r => r.date || r.description) // Skip empty rows
    .map(r => ({
      date: String(r.date || '').trim(),
      type: String(r.type || '').trim(),
      site: String(r.site || '').trim(),
      head: String(r.head || '').trim(),
      job: String(r.job || '').trim(),
      poWoNo: String(r.poWoNo || '').trim(),
      mode: String(r.mode || '').trim(),
      description: String(r.description || '').trim(),
      received: r.received ? Number(r.received) : undefined,
      spent: r.spent ? Number(r.spent) : undefined,
      remarks: String(r.remarks || '').trim(),
    }));
}

/**
 * Generate an Excel file with petty cash data.
 */
export async function generateExcelFile(
  data: Array<{
    date: string;
    voucherNo: string;
    siteCode?: string;
    category?: string;
    jobCode?: string;
    jobDescription?: string;
    referenceNo?: string;
    paymentMode?: string;
    description: string;
    received?: number;
    spent?: number;
    balance: number;
    remarks?: string;
  }>,
  filename: string
) {
  const workbook = new Workbook();
  const worksheet = workbook.addWorksheet('Site Petty Cash');

  // Headers
  const headers = ['Date', 'Voucher', 'Site', 'Head', 'Job Code', 'Job Details', 'PO / WO No', 'Mode', 'Description', 'Received', 'Spent', 'Balance', 'Remarks'];
  worksheet.addRow(headers);

  // Style header row
  const headerRow = worksheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } };
  headerRow.alignment = { horizontal: 'center', vertical: 'center' };

  // Add data rows
  for (const row of data) {
    worksheet.addRow([
      row.date,
      row.voucherNo,
      row.siteCode,
      row.category,
      row.jobCode,
      row.jobDescription,
      row.referenceNo,
      row.paymentMode,
      row.description,
      row.received,
      row.spent,
      row.balance,
      row.remarks,
    ]);
  }

  // Format columns
  worksheet.columns = [
    { width: 12 }, // Date
    { width: 16 }, // Voucher
    { width: 10 }, // Site
    { width: 20 }, // Head
    { width: 10 }, // Job Code
    { width: 20 }, // Job Details
    { width: 12 }, // PO/WO No
    { width: 10 }, // Mode
    { width: 20 }, // Description
    { width: 12, numFmt: '#,##0.00' }, // Received
    { width: 12, numFmt: '#,##0.00' }, // Spent
    { width: 12, numFmt: '#,##0.00' }, // Balance
    { width: 20 }, // Remarks
  ];

  // Add currency format and alignment to numeric columns
  for (let i = 2; i <= data.length + 1; i++) {
    const row = worksheet.getRow(i);
    ['J', 'K', 'L'].forEach(col => {
      const cell = row.getCell(col);
      cell.numFmt = '#,##0.00';
      cell.alignment = { horizontal: 'right' };
    });
    row.getCell('A').numFmt = 'yyyy-mm-dd'; // Date format
  }

  // Generate and download
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
