'use strict';
const { PDFDocument } = require('pdf-lib');
const JSZip = require('jszip');

/** One PDF page per JPEG, A4 width, height follows the picture. */
async function buildPdf(jpegs) {
  const doc = await PDFDocument.create();
  doc.setCreator('QuickScan');
  for (const buf of jpegs) {
    const img = await doc.embedJpg(buf);
    const width = 595;
    const height = Math.round((width * img.height) / img.width);
    const page = doc.addPage([width, height]);
    page.drawImage(img, { x: 0, y: 0, width, height });
  }
  return Buffer.from(await doc.save());
}

const escapeXml = (s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function buildDocx(text) {
  const body = String(text).split(/\r?\n/).map((l) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(l)}</w:t></w:r></w:p>`).join('');
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const zip = new JSZip();
  zip.file('[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', head + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', head + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const clean = (s) => String(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 80) || 'Scan';

/** Files for an export. PNG is produced by the window, which can decode JPEGs. */
async function buildExport(scan, format, fs) {
  const name = clean(scan.name);
  switch (format) {
    case 'pdf': return [{ name: `${name}.pdf`, data: fs.readFileSync(scan.pdf) }];
    case 'jpg': return scan.pagePaths.map((p, i) => ({ name: scan.pagePaths.length > 1 ? `${name} ${i + 1}.jpg` : `${name}.jpg`, data: fs.readFileSync(p) }));
    case 'txt': return [{ name: `${name}.txt`, data: Buffer.from(scan.text, 'utf8') }];
    case 'docx': return [{ name: `${name}.docx`, data: await buildDocx(scan.text) }];
    default: throw new Error('Unknown format ' + format);
  }
}

module.exports = { buildPdf, buildDocx, buildExport, clean };
