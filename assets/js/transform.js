/*
 * Anonymization methods: consistent fake, mask, fixed value and random.
 *
 * Fake and random values come from the browser's crypto random source and are
 * never computed from the original value (there is no hash to reverse). Presets
 * and word lists at the top of this file are easy to customize.
 */
(function (root) {
  'use strict';

  var FIRST = ('Emma Liam Olivia Noah Ava Ethan Sofia Lucas Mia Mason Amara Kofi Zara Omar Leila Hassan Priya Arjun Anika Rohan ' +
    'Mei Kenji Yuki Hana Diego Lucia Mateo Elena Carlos Ines Nina Felix Clara Oscar Greta Hugo Astrid Lars Freya Emil ' +
    'Grace Henry Alice Samuel Ruby Daniel Naomi Isaac Vera Julian Tessa Marcus Iris Simon Nadia Victor Maya Adrian Celia Theo').split(' ');
  var LAST = ('Clark Bennett Hayes Morgan Reed Foster Brooks Ellis Porter Walsh Okafor Mensah Diallo Haddad Nasser Rahman Patel Mehta Iyer Kapoor ' +
    'Chen Tanaka Sato Nguyen Park Garcia Romero Vargas Silva Costa Moreau Laurent Fischer Weber Keller Novak Kowalski Petrov Lindberg Hansen ' +
    'Doyle Murphy Campbell Fraser Griffin Holland Jensen Knight Lawson Marsh Nolan Parsons Quinn Russell Shaw Turner Vaughn Wallace York Zimmer').split(' ');
  var STREETS = ('Maple Cedar Willow Birch Juniper Aspen Hawthorn Magnolia Laurel Chestnut Harbor Meadow Orchard Prairie Summit Valley ' +
    'Lantern Copper Granite Amber Falcon Heron Sparrow Clover Bramble Thistle Fern Ivy Sage Linden').split(' ');
  var SUFFIXES = ['Street', 'Avenue', 'Road', 'Lane', 'Drive', 'Court', 'Way', 'Place'];
  var CITIES = ['Riverton', 'Fairhaven', 'Oakdale', 'Westbrook', 'Lakewood', 'Millfield', 'Stonebridge', 'Ashford', 'Brookhaven', 'Glenwood'];
  var DOMAINS = ['example.com', 'example.org', 'example.net']; // reserved by RFC 2606

  /** Presets. `mask` holds the mask settings applied when a preset is chosen. */
  var PRESETS = {
    email: { label: 'Email', mask: { keepFirst: 1, keepLast: 0 } },
    phone: { label: 'Phone number', mask: { keepFirst: 0, keepLast: 4 } },
    name: { label: 'Full name', mask: { keepFirst: 1, keepLast: 0 } },
    address: { label: 'Address', mask: { keepFirst: 1, keepLast: 0 } },
    generic: { label: 'Other text or ID', mask: { keepFirst: 1, keepLast: 1 } }
  };

  /* ---------- randomness ---------- */

  var pool = new Uint32Array(1024), used = pool.length;
  function int(max) {
    var limit = Math.floor(4294967296 / max) * max, x;
    do {
      if (used === pool.length) { crypto.getRandomValues(pool); used = 0; }
      x = pool[used++];
    } while (x >= limit);
    return x % max;
  }
  function pick(list) { return list[int(list.length)]; }
  function digits(n) { var s = ''; while (n-- > 0) s += int(10); return s; }
  function letter() { return String.fromCharCode(97 + int(26)); }

  /* ---------- generators ----------
   * Each takes the original value (used only for its general shape) and a
   * `level`. Higher levels widen the range so unique values never run out. */

  var GENERATE = {
    email: function (v, level) {
      return (pick(FIRST) + '.' + pick(LAST)).toLowerCase() + digits(3 + level) + '@' + pick(DOMAINS);
    },
    phone: function (v, level) {
      // 555-0100 to 555-0199 is set aside for fictional use in North America.
      var area;
      do { area = 200 + int(800); } while (area % 100 === 11);
      return '(' + area + ') 555-01' + digits(2) + (level ? ' x' + digits(2 + level) : '');
    },
    name: function (v, level) {
      if (!/\s/.test(v.trim())) { // first-name or last-name columns
        var single = pick(int(2) ? FIRST : LAST);
        for (var i = 0; i < level; i++) single += '-' + pick(LAST);
        return single;
      }
      var initials = '';
      for (var k = 0; k < level; k++) initials += letter().toUpperCase() + '. ';
      return pick(FIRST) + ' ' + initials + pick(LAST);
    },
    address: function (v, level) {
      return (100 + int(9900)) + ' ' + pick(STREETS) + ' ' + pick(SUFFIXES) +
        (level ? ' Unit ' + digits(2 + level) : '') +
        (/[,\n\r]/.test(v) ? ', ' + pick(CITIES) + ' 00' + digits(3) : '');
    },
    generic: function (v, level) {
      var out = '', prev = false, chars = Array.from(v), changed = false;
      chars.forEach(function (ch, i) {
        if (/\p{N}/u.test(ch)) {
          // Avoid inventing leading zeros: spreadsheets would drop them.
          var leads = !prev && ch !== '0' && /\p{N}/u.test(chars[i + 1] || '');
          out += leads ? 1 + int(9) : int(10);
          prev = changed = true;
        } else {
          if (/\p{L}/u.test(ch)) {
            out += ch !== ch.toLowerCase() ? letter().toUpperCase() : letter();
            changed = true;
          } else if (!/\p{M}/u.test(ch)) {
            out += ch;
          }
          prev = false;
        }
      });
      if (!changed) { out = ''; for (var k = 0; k < 8; k++) out += letter(); }
      if (level) out += prev ? digits(level) : Array.from({ length: level }, letter).join('');
      return out;
    }
  };

  /* ---------- masking ---------- */

  function maskChars(chars, isTarget, keepFirst, keepLast, symbol) {
    var total = chars.filter(isTarget).length, seen = 0;
    // If the kept part would reveal the whole value, keep nothing instead.
    if (keepFirst + keepLast >= total) keepFirst = keepLast = 0;
    return chars.map(function (ch) {
      if (!isTarget(ch)) return ch;
      seen++;
      return seen <= keepFirst || seen > total - keepLast ? ch : symbol;
    }).join('');
  }

  function isVisible(ch) { return !/\s/u.test(ch); }
  function isContent(ch) { return !/[\s\p{P}]/u.test(ch); }

  function mask(v, cfg) {
    var first = cfg.keepFirst, last = cfg.keepLast, symbol = cfg.maskChar;
    if (v.trim() === '') return symbol.repeat(4);

    if (cfg.type === 'email') {
      var at = v.lastIndexOf('@');
      if (at > 0) {
        return maskChars(Array.from(v.slice(0, at)), isVisible, first, last, symbol) +
          (cfg.keepDomain ? v.slice(at) : '@' + maskChars(Array.from(v.slice(at + 1)), isContent, 0, 0, symbol));
      }
    }
    if (!Array.from(v).some(isContent)) return maskChars(Array.from(v), isVisible, 0, 0, symbol);
    if (cfg.type === 'name' || cfg.type === 'address') {
      return v.split(/(\s+)/).map(function (word) {
        return maskChars(Array.from(word), isContent, first, last, symbol);
      }).join('');
    }
    return maskChars(Array.from(v), isContent, first, last, symbol);
  }

  /* ---------- engine ---------- */

  /** Values with the same key count as "the same" for consistent replacement. */
  function matchKey(v, type) {
    if (type === 'generic') return v;
    var key = v.trim().toLowerCase();
    return type === 'phone' ? key.replace(/[\s().-]/g, '') || key : key;
  }

  /** One engine per loaded file: it remembers original -> fake assignments. */
  function createEngine() {
    var maps = {}, taken = {}, levels = {};

    function fake(v, type) {
      var map = maps[type] || (maps[type] = new Map());
      var set = taken[type] || (taken[type] = new Set());
      var key = matchKey(v, type), hit = map.get(key);
      if (hit !== undefined) return hit;
      // Once a word list runs out, stay on the wider range so large files stay
      // fast. Generic values start again each time: their range depends on shape.
      var pool = type === 'name' && !/\s/.test(key) ? 'single' : type;
      var level = type === 'generic' ? 0 : levels[pool] || 0;
      for (var attempt = 1; ; attempt++) {
        var candidate = GENERATE[type](v, level);
        if (set.has(candidate) || matchKey(candidate, type) === key) {
          if (attempt % 25 === 0) levels[pool] = ++level;
          continue;
        }
        set.add(candidate);
        map.set(key, candidate);
        return candidate;
      }
    }

    function random(v, type) {
      var candidate;
      do { candidate = GENERATE[type](v, 0); } while (candidate === v);
      return candidate;
    }

    return {
      apply: function (v, cfg, keepEmpty) {
        if (keepEmpty && v.trim() === '') return v;
        switch (cfg.method) {
          case 'fake': return fake(v, cfg.type);
          case 'mask': return mask(v, cfg);
          case 'fixed': return cfg.fixed;
          case 'random': return random(v, cfg.type);
        }
        throw new Error('Unknown method: ' + cfg.method);
      }
    };
  }

  function defaultConfig(type) {
    return Object.assign({ type: type, method: 'fake', fixed: 'REDACTED', maskChar: '*', keepDomain: true }, PRESETS[type].mask);
  }

  /* ---------- suggestions ---------- */

  /** Guess a preset from the header and sample values, or return null. */
  function suggest(header, samples) {
    var h = header.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
    var vals = samples.filter(function (v) { return v.trim() !== ''; });
    function most(test) { return vals.length > 0 && vals.filter(test).length >= vals.length / 2; }

    if (most(function (v) { return /^\s*[^\s@]+@[^\s@]+\.[^\s@]+\s*$/.test(v); })) return 'email';
    if (/\b(tele)?phone|\b(mobile|cell|tel|fax)\b/.test(h) &&
        most(function (v) { return v.replace(/\D/g, '').length >= 7; })) return 'phone';
    if (/^((full|first|last|given|family|middle|customer|client|contact|employee|patient|student) )*name$|^(surname|firstname|lastname|fullname)$/.test(h)) return 'name';
    if (/\b(address|addr|street)\b/.test(h) && !/\b(ip|mac|web|url|email)\b/.test(h)) return 'address';
    return null;
  }

  var api = { PRESETS: PRESETS, createEngine: createEngine, defaultConfig: defaultConfig, suggest: suggest };
  root.CsvAnonymizerTransform = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
