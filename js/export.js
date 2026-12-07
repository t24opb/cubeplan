/*
 CubePlanner — writes an Excel workbook (.xlsx) in the browser.

 An .xlsx file is a zip of small XML files. This writes the few that
 Excel, Numbers and Google Sheets need, with the zip entries stored
 uncompressed, so no library is loaded for it.

 SPExport.workbook([{ name, columns: [{ title, width }], rows: [[...]] }])
 returns the file's bytes. A cell that is a number is written as a
 number; anything else as text; null, undefined and '' leave it empty.
*/
(function (root) {
  'use strict';

  var CRC = (function () {
    var table = [];
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /** A zip of { name, text } files, stored without compression. */
  function zip(files) {
    var encoder = new TextEncoder();
    var parts = files.map(function (file) {
      var data = encoder.encode(file.text);
      return { name: encoder.encode(file.name), data: data, crc: crc32(data) };
    });
    var size = 22;
    parts.forEach(function (p) { size += 30 + p.name.length + p.data.length + 46 + p.name.length; });
    var out = new Uint8Array(size), view = new DataView(out.buffer), at = 0;
    // 1 January 2026, midnight: the files carry no time of their own.
    var time = 0, date = ((2026 - 1980) << 9) | (1 << 5) | 1;
    function u16(v) { view.setUint16(at, v, true); at += 2; }
    function u32(v) { view.setUint32(at, v, true); at += 4; }
    function raw(bytes) { out.set(bytes, at); at += bytes.length; }
    parts.forEach(function (p) {
      p.offset = at;
      u32(0x04034b50); u16(20); u16(0); u16(0); u16(time); u16(date);
      u32(p.crc); u32(p.data.length); u32(p.data.length); u16(p.name.length); u16(0);
      raw(p.name); raw(p.data);
    });
    var directory = at;
    parts.forEach(function (p) {
      u32(0x02014b50); u16(20); u16(20); u16(0); u16(0); u16(time); u16(date);
      u32(p.crc); u32(p.data.length); u32(p.data.length); u16(p.name.length); u16(0); u16(0);
      u16(0); u16(0); u32(0); u32(p.offset);
      raw(p.name);
    });
    var directorySize = at - directory;
    u32(0x06054b50); u16(0); u16(0); u16(parts.length); u16(parts.length); u32(directorySize); u32(directory); u16(0);
    return out;
  }

  function xml(text) {
    return String(text)
      // Characters XML does not allow at all.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /** A1, B1 … Z1, AA1 … for a column counted from 0. */
  function column(index) {
    var name = '';
    for (var n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
    return name;
  }
  function cell(value, ref, style) {
    if (value === null || value === undefined || value === '') return '';
    var s = style ? ' s="' + style + '"' : '';
    if (typeof value === 'number' && isFinite(value)) return '<c r="' + ref + '"' + s + '><v>' + value + '</v></c>';
    return '<c r="' + ref + '"' + s + ' t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>';
  }
  /** A sheet's name as Excel allows it: 31 characters, none of [ ] : * ? / \ */
  function sheetName(name, index) {
    return (String(name || '').replace(/[\[\]:*?\/\\]/g, ' ').trim().slice(0, 31)) || 'Sheet' + (index + 1);
  }

  var MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  var RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  var HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

  function sheetXml(sheet) {
    var columns = sheet.columns || [];
    var rows = [columns.map(function (c) { return c.title; })].concat(sheet.rows || []);
    var body = rows.map(function (row, r) {
      return '<row r="' + (r + 1) + '">' + row.map(function (value, c) { return cell(value, column(c) + (r + 1), r === 0 ? 1 : 0); }).join('') + '</row>';
    }).join('');
    var widths = columns.map(function (c, i) {
      return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + (c.width || 12) + '" customWidth="1"/>';
    }).join('');
    return HEAD + '<worksheet xmlns="' + MAIN + '">' +
      // The headings stay in view as the sheet is scrolled.
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      (widths ? '<cols>' + widths + '</cols>' : '') +
      '<sheetData>' + body + '</sheetData></worksheet>';
  }

  function workbook(sheets) {
    var files = [];
    files.push({ name: '[Content_Types].xml', text: HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>' });
    files.push({ name: '_rels/.rels', text: HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="' + RELS + '/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    files.push({ name: 'xl/workbook.xml', text: HEAD +
      '<workbook xmlns="' + MAIN + '" xmlns:r="' + RELS + '"><bookViews><workbookView/></bookViews><sheets>' +
      sheets.map(function (s, i) { return '<sheet name="' + xml(sheetName(s.name, i)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') +
      '</sheets></workbook>' });
    files.push({ name: 'xl/_rels/workbook.xml.rels', text: HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="' + RELS + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + RELS + '/styles" Target="styles.xml"/></Relationships>' });
    // Two looks: plain, and bold for the headings.
    files.push({ name: 'xl/styles.xml', text: HEAD +
      '<styleSheet xmlns="' + MAIN + '">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>' });
    sheets.forEach(function (s, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', text: sheetXml(s) }); });
    return zip(files);
  }

  /** A CSV file's text from rows of cells, as Excel reads it. */
  function csv(rows) {
    return rows.map(function (row) {
      return row.map(function (value) {
        var text = value === null || value === undefined ? '' : String(value);
        return /[",;\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
      }).join(',');
    }).join('\r\n') + '\r\n';
  }

  var api = { workbook: workbook, csv: csv, crc32: crc32, column: column };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SPExport = api;
})(typeof window !== 'undefined' ? window : globalThis);
