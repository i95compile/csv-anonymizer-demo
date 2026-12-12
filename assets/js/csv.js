/*
 * CSV reading and writing.
 *
 * Fields are stored as their RAW source text (including any surrounding quotes)
 * and every row remembers its own line ending. Columns that are not anonymized
 * are therefore written back exactly as they appeared in the source file,
 * except for cells changed by the optional formula protection.
 */
(function (root) {
  'use strict';

  var DELIMITERS = [',', ';', '\t', '|'];
  var DELIMITER_NAMES = { ',': 'Comma', ';': 'Semicolon', '\t': 'Tab', '|': 'Pipe' };
  var QUOTE = 34, LF = 10, CR = 13;

  /** An error whose message is safe and useful to show to the user. */
  class CsvError extends Error {
    constructor(title, message) {
      super(message);
      this.name = 'CsvError';
      this.title = title;
    }
  }

  /** Decode bytes as strict UTF-8. Never guesses: a wrong guess corrupts text. */
  function decode(buffer) {
    var b = new Uint8Array(buffer);
    if (b.length === 0) {
      throw new CsvError('This file is empty', 'Choose a CSV file that has a header row and at least one row of data.');
    }
    if (b[0] === 0x50 && b[1] === 0x4b && b[2] <= 8) {
      throw new CsvError('This is a spreadsheet or ZIP file, not a CSV',
        'Open it in your spreadsheet app and save it as “CSV UTF-8”, then try again.');
    }
    if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) {
      throw new CsvError('This file uses UTF-16 encoding',
        'Only UTF-8 is supported. Save the file again as “CSV UTF-8”, then try again.');
    }
    var text;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
    } catch (e) {
      throw new CsvError('This file is not valid UTF-8',
        'It was probably saved with an older encoding such as Windows-1252, so accented characters could be damaged. Save it again as “CSV UTF-8”, then try again.');
    }
    if (text.indexOf('\u0000') !== -1) {
      throw new CsvError('This does not look like a text file',
        'It contains binary data. Choose a plain-text CSV file.');
    }
    return text;
  }

  function countLines(s) {
    var m = s.match(/\r\n|\r|\n/g);
    return m ? m.length : 0;
  }

  /** Split text into records of raw fields, beginning at index `start`. */
  function scan(text, start, line, delimiter, limit) {
    var D = delimiter.charCodeAt(0);
    var n = text.length;
    var out = { prefix: '', rows: [], eols: [], lines: [] };
    var i = start;

    function readEol() {
      var c = text.charCodeAt(i);
      if (i >= n || (c !== LF && c !== CR)) return '';
      line++;
      if (c === CR && text.charCodeAt(i + 1) === LF) { i += 2; return '\r\n'; }
      i++;
      return c === CR ? '\r' : '\n';
    }

    while (i < n && out.rows.length < limit) {
      // Blank lines are not records, but they are kept for a faithful export.
      var blank = readEol();
      if (blank) {
        if (out.eols.length) out.eols[out.eols.length - 1] += blank;
        else out.prefix += blank;
        continue;
      }

      var row = [];
      out.lines.push(line);
      for (;;) {
        var s = i;
        if (text.charCodeAt(i) === QUOTE) {
          i++;
          for (;;) {
            var q = text.indexOf('"', i);
            if (q === -1) {
              throw new CsvError('A quoted value is never closed',
                'The value starting on line ' + line + ' opens with a double quote (") but has no closing quote. Fix that line and try again.');
            }
            if (text.charCodeAt(q + 1) === QUOTE) { i = q + 2; continue; }
            i = q + 1;
            break;
          }
          line += countLines(text.slice(s, i));
          var c = text.charCodeAt(i);
          if (i < n && c !== D && c !== LF && c !== CR) {
            throw new CsvError('Unexpected text after a quoted value',
              'On line ' + line + ', there is extra text after a closing double quote. Quotes inside a quoted value must be doubled (""). Fix that line and try again.');
          }
        } else {
          while (i < n) {
            var u = text.charCodeAt(i);
            if (u === D || u === LF || u === CR) break;
            i++;
          }
        }
        row.push(text.slice(s, i));
        if (i < n && text.charCodeAt(i) === D) { i++; continue; }
        break;
      }
      out.rows.push(row);
      out.eols.push(readEol());
    }
    return out;
  }

  /** Pick the delimiter that splits the first records most consistently. */
  function detectDelimiter(text, start) {
    var best = ',', bestScore = 0;
    DELIMITERS.forEach(function (d) {
      var rows;
      try { rows = scan(text, start, 1, d, 25).rows; } catch (e) { return; }
      if (!rows.length) return;
      var width = rows[0].length;
      if (width < 2) return;
      var consistent = rows.every(function (r) { return r.length === width; });
      var score = width + (consistent ? 1e6 : 0);
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  }

  /**
   * Parse a CSV string. Throws CsvError rather than repairing anything, because
   * a shifted column could put personal data in a column nobody anonymized.
   */
  function parse(text) {
    var prefix = '', pos = 0, line = 1;
    if (text.charCodeAt(0) === 0xfeff) { prefix = '﻿'; pos = 1; }

    // Excel's optional "sep=;" hint line.
    var delimiter;
    var hint = /^sep=([,;\t|])(\r\n|\r|\n)/i.exec(text.slice(pos, pos + 8));
    if (hint) {
      delimiter = hint[1];
      prefix += hint[0];
      pos += hint[0].length;
      line = 2;
    } else {
      delimiter = detectDelimiter(text, pos);
    }

    var r = scan(text, pos, line, delimiter, Infinity);
    if (!r.rows.length) {
      throw new CsvError('This file is empty', 'Choose a CSV file that has a header row and at least one row of data.');
    }
    if (r.rows.length === 1) {
      throw new CsvError('No data rows found', 'This file only has a header row, so there is nothing to anonymize.');
    }

    var width = r.rows[0].length, bad = [], badCount = 0;
    for (var i = 1; i < r.rows.length; i++) {
      if (r.rows[i].length !== width) {
        badCount++;
        if (bad.length < 4) bad.push('line ' + r.lines[i] + ' has ' + r.rows[i].length);
      }
    }
    if (badCount) {
      var more = badCount - bad.length;
      throw new CsvError('Some rows have the wrong number of columns',
        'The header has ' + width + (width === 1 ? ' column' : ' columns') + ', but ' + bad.join(', ') +
        (more ? ', and ' + more + ' more ' + (more === 1 ? 'row also differs' : 'rows also differ') : '') +
        '. A common cause is a value containing a ' + DELIMITER_NAMES[delimiter].toLowerCase() +
        ' without quotes around it. Fix the file and try again.');
    }

    return {
      prefix: prefix + r.prefix,
      delimiter: delimiter,
      delimiterName: DELIMITER_NAMES[delimiter],
      headerRaw: r.rows[0],
      headerEol: r.eols[0],
      headers: r.rows[0].map(value),
      rows: r.rows.slice(1),
      eols: r.eols.slice(1)
    };
  }

  /** Raw field text -> actual value. */
  function value(raw) {
    return raw.charCodeAt(0) === QUOTE ? raw.slice(1, -1).replace(/""/g, '"') : raw;
  }

  /** Actual value -> field text, quoted when needed or when the source was. */
  function encode(val, delimiter, wasQuoted, onlyColumn) {
    if (wasQuoted || (onlyColumn && val === '') ||
        val.indexOf(delimiter) !== -1 || /["\r\n]/.test(val)) {
      return '"' + val.replace(/"/g, '""') + '"';
    }
    return val;
  }

  // A formula trigger (ASCII or full-width), looking past any leading
  // whitespace, control characters and invisible characters.
  var FORMULA_START = /^[\s\p{C}]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/u;
  // A plain signed number, such as -12.5, -1,234 or +3e5, cannot run anything.
  var PLAIN_NUMBER = /^[+-](\d[\d.,]*|[.,]\d+)(e[+-]?\d+)?%?$/i;

  function isFormulaLike(val) {
    return FORMULA_START.test(val) && !PLAIN_NUMBER.test(val.trim());
  }

  /** Put an apostrophe before formula-like values so they are read as text. */
  function protect(val) { return isFormulaLike(val) ? "'" + val : val; }

  /** Protect a raw field, leaving its source text alone when it is safe. */
  function protectRaw(raw, doc, guard) {
    var val = value(raw);
    if (!isFormulaLike(val)) return raw;
    guard.count++;
    return encode(protect(val), doc.delimiter, raw.charCodeAt(0) === QUOTE, false);
  }

  /**
   * Pass `guard` ({ count: 0 }) to formatHeader and formatRows to turn formula
   * protection on; it counts the cells changed. Leave it out to keep values.
   */
  function formatHeader(doc, guard) {
    var cells = guard ? doc.headerRaw.map(function (raw) { return protectRaw(raw, doc, guard); }) : doc.headerRaw;
    return doc.prefix + cells.join(doc.delimiter) + doc.headerEol;
  }

  /**
   * Write rows [from, to). `replaced` maps a column index to its array of new
   * values; every other column is copied verbatim from the source.
   */
  function formatRows(doc, replaced, from, to, guard) {
    var cols = Object.keys(replaced).map(Number);
    var only = doc.headerRaw.length === 1;
    var out = '';
    for (var r = from; r < to; r++) {
      var src = doc.rows[r], row = src;
      if (cols.length) {
        row = src.slice();
        for (var k = 0; k < cols.length; k++) {
          var c = cols[k];
          row[c] = encode(replaced[c][r], doc.delimiter, src[c].charCodeAt(0) === QUOTE, only);
        }
      }
      if (guard) row = row.map(function (raw) { return protectRaw(raw, doc, guard); });
      out += row.join(doc.delimiter) + doc.eols[r];
    }
    return out;
  }

  var api = {
    CsvError: CsvError, decode: decode, parse: parse, value: value,
    encode: encode, protect: protect, formatHeader: formatHeader, formatRows: formatRows
  };
  root.CsvAnonymizerCsv = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
