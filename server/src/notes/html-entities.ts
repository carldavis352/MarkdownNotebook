/**
 * HTML character references (`&lpar;`, `&#40;`, `&#x28;`) decoded the way a browser decodes them in
 * a note's text, for the characters a file name can hold: punctuation, white space, Latin-1
 * letters and common typography. A reference outside that set stays as written. A name in the
 * wrong case (`&LPAR;`) is read too, though a browser would not: reading too much as a file name
 * only ever keeps a file, never deletes one.
 */

/** ASCII punctuation and white space, with every HTML name each has. */
const ASCII: Record<string, string> = {
  tab: '\t', newline: '\n', excl: '!', quot: '"', num: '#', dollar: '$', percnt: '%', amp: '&', apos: "'",
  lpar: '(', rpar: ')', ast: '*', midast: '*', plus: '+', comma: ',', period: '.', sol: '/', colon: ':',
  semi: ';', lt: '<', equals: '=', gt: '>', quest: '?', commat: '@', lsqb: '[', lbrack: '[', bsol: '\\',
  rsqb: ']', rbrack: ']', hat: '^', lowbar: '_', underbar: '_', grave: '`', diacriticalgrave: '`',
  lcub: '{', lbrace: '{', verbar: '|', vert: '|', verticalline: '|', rcub: '}', rbrace: '}',
  nonbreakingspace: ' ', hyphen: '‐', dash: '‐', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', euro: '€',
  trade: '™', bull: '•', bullet: '•',
};

/** The Latin-1 names, for U+00A0 to U+00FF in order. A browser decodes these without a `;` too. */
const LATIN1 = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 ' +
  'acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde ' +
  'Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute ' +
  'Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde ' +
  'auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ' +
  'ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ');

/** Each name as HTML spells it, and in lower case (which `Eacute` and `eacute` share: `é`). */
const NAMED = new Map<string, string>(Object.entries(ASCII));
LATIN1.forEach((name, i) => {
  const char = String.fromCharCode(0xa0 + i);
  NAMED.set(name, char);
  if (!NAMED.has(name.toLowerCase())) NAMED.set(name.toLowerCase(), char);
});
const lookUp = (name: string): string | undefined => NAMED.get(name) ?? NAMED.get(name.toLowerCase());
/** Names a browser decodes without a `;`: Latin-1's, and these. Six letters at most. */
const LEGACY = new Set([...LATIN1.map((n) => n.toLowerCase()), 'amp', 'lt', 'gt', 'quot']);
const LONGEST_LEGACY = 6;

/** What a browser reads `&#128;` to `&#159;` as: windows-1252 (a space for the few it leaves out). */
const C1 = '€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ';

function fromCode(code: number): string {
  if (!(code > 0 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff)) return '�';
  if (code >= 0x80 && code <= 0x9f) return C1[code - 0x80] === ' ' ? String.fromCharCode(code) : C1[code - 0x80]!;
  return String.fromCodePoint(code);
}

/**
 * Character references in `text` decoded: named ones from the set above (with a `;`, or for the
 * old Latin-1 ones and `&amp`, `&lt`, `&gt`, `&quot`, without), and numeric ones with or without a
 * `;` (`&#32`), as browsers do. One pass, so a text of any length takes time in proportion to it.
 */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]{0,31}))(;?)/g, (all, dec?: string, hex?: string, name?: string, semi?: string) => {
    const digits = (dec ?? hex)?.replace(/^0+/, '');
    // (A long run of digits is past the last character; it is not read as a number.)
    if (dec !== undefined) return fromCode(digits!.length > 8 ? Infinity : Number(digits));
    if (hex !== undefined) return fromCode(digits!.length > 7 ? Infinity : parseInt(digits!, 16) || 0);
    const char = semi ? lookUp(name!) : undefined;
    if (char !== undefined) return char;
    // Without a `;` (or with one after an unknown name), the longest old name it starts with.
    for (let n = Math.min(name!.length, LONGEST_LEGACY); n >= 2; n--) {
      const start = name!.slice(0, n);
      if (LEGACY.has(start.toLowerCase())) return lookUp(start)! + name!.slice(n) + semi;
    }
    return all;
  });
}
