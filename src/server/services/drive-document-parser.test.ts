import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  getGoogleWorkspaceExportTarget,
  isInspectableDriveMimeType,
  parseDriveDocumentBuffer,
} from './drive-document-parser';

function buildMinimalTextPdf(text: string): Buffer {
  const safeText = text.replace(/[()\\]/g, ' ');
  const contentStream = `BT /F1 12 Tf 72 720 Td (${safeText}) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(contentStream, 'utf8')} >> stream\n${contentStream}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

test('parseDriveDocumentBuffer extracts text from real DOCX, PPTX, XLSX, and PDF buffers', async () => {
  // DOCX
  const docxZip = new JSZip();
  docxZip.file(
    'word/document.xml',
    '<w:document><w:body><w:p><w:r><w:t>Chapitre 1 : Pharmacologie générale</w:t></w:r></w:p></w:body></w:document>'
  );
  const docxBuf = await docxZip.generateAsync({ type: 'nodebuffer' });
  const docxRes = await parseDriveDocumentBuffer({
    buffer: docxBuf,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    fileName: 'cours.docx',
  });
  assert.equal(docxRes.inspectionStatus, 'inspected');
  assert.ok(docxRes.text.includes('Pharmacologie générale'));

  // PPTX
  const pptxZip = new JSZip();
  pptxZip.file(
    'ppt/slides/slide1.xml',
    '<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Chapitre 2 : Botanique systématique</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
  );
  const pptxBuf = await pptxZip.generateAsync({ type: 'nodebuffer' });
  const pptxRes = await parseDriveDocumentBuffer({
    buffer: pptxBuf,
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    fileName: 'slides.pptx',
  });
  assert.equal(pptxRes.inspectionStatus, 'inspected');
  assert.ok(pptxRes.text.includes('Botanique systématique'));

  // XLSX
  const xlsxZip = new JSZip();
  xlsxZip.file('xl/sharedStrings.xml', '<sst><si><t>Biochimie</t></si><si><t>Semestre 1</t></si></sst>');
  xlsxZip.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>'
  );
  const xlsxBuf = await xlsxZip.generateAsync({ type: 'nodebuffer' });
  const xlsxRes = await parseDriveDocumentBuffer({
    buffer: xlsxBuf,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName: 'programme.xlsx',
  });
  assert.equal(xlsxRes.inspectionStatus, 'inspected');
  assert.ok(xlsxRes.text.includes('Biochimie | Semestre 1'));

  // Text-based PDF
  const pdfBuf = buildMinimalTextPdf('Chapitre 1 Chimie Analytique Dosage Acide Base');
  const pdfRes = await parseDriveDocumentBuffer({
    buffer: pdfBuf,
    mimeType: 'application/pdf',
    fileName: 'chimie.pdf',
  });
  assert.equal(pdfRes.inspectionStatus, 'inspected');
  assert.ok(pdfRes.text.includes('Chimie Analytique'));
});

test('parseDriveDocumentBuffer marks scanned PDFs and unsupported binaries honestly without fabricating content', async () => {
  const emptyPdf = buildMinimalTextPdf('');
  const scannedRes = await parseDriveDocumentBuffer({
    buffer: emptyPdf,
    mimeType: 'application/pdf',
    fileName: 'scan_emd.pdf',
  });
  assert.equal(scannedRes.inspectionStatus, 'scanned_pdf_review');
  assert.equal(scannedRes.text, '');

  const unsupportedRes = await parseDriveDocumentBuffer({
    buffer: Buffer.from('binary'),
    mimeType: 'application/msword',
    fileName: 'legacy.doc',
  });
  assert.equal(unsupportedRes.inspectionStatus, 'unsupported_format');
  assert.equal(unsupportedRes.text, '');

  assert.ok(getGoogleWorkspaceExportTarget('application/vnd.google-apps.document'));
  assert.equal(isInspectableDriveMimeType('image/jpeg', 'photo.jpg'), false);
});
