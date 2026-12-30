import * as iconv from 'iconv-lite';
import { normalize } from './core';

export const formats = {
  utf8: { label: 'UTF-8', codec: 'utf8', prefix: '' },
  utf8bom: { label: 'UTF-8 BOM', codec: 'utf8', prefix: 'efbbbf' },
  cp932: { label: 'Shift_JIS (CP932)', codec: 'cp932', prefix: '' },
  eucjp: { label: 'EUC-JP', codec: 'eucjp', prefix: '' },
  utf16le: { label: 'UTF-16 LE BOM', codec: 'utf16le', prefix: 'fffe' },
  utf16be: { label: 'UTF-16 BE BOM', codec: 'utf16be', prefix: 'feff' },
} as const;
export type Encoding = keyof typeof formats;
export const encodings = Object.keys(formats) as Encoding[];

function read(bytes: Buffer, encoding: Encoding) {
  const { codec, prefix } = formats[encoding];
  if (!bytes.subarray(0, prefix.length / 2).equals(Buffer.from(prefix, 'hex'))) return;
  const payload = bytes.subarray(prefix.length / 2);
  const text = iconv.decode(payload, codec, { stripBOM: false });
  if (
    !iconv.encode(text, codec, { addBOM: false }).equals(payload) ||
    text.includes('\0') ||
    /[\uD800-\uDFFF]/u.test(text)
  )
    return;
  return text;
}

// Many EUC-JP kana pairs also decode as two half-width CP932 characters.
// Prefer kana in ambiguous Japanese text. ASCII defaults to UTF-8.
function detect(raw: Buffer): Encoding {
  for (const k of encodings) {
    const { prefix } = formats[k];
    if (prefix && raw.subarray(0, prefix.length / 2).toString('hex') === prefix) return k;
  }
  if (read(raw, 'utf8') !== undefined) return 'utf8';
  const sjis = read(raw, 'cp932'),
    euc = read(raw, 'eucjp');
  if (
    euc !== undefined &&
    (sjis === undefined ||
      ((/[ぁ-んァ-ヶ]/.test(euc) || /[｡-ﾟ]{4}/.test(sjis)) && !/[ぁ-んァ-ヶ]/.test(sjis)))
  )
    return 'eucjp';
  return 'cp932';
}

export function decode(raw: Buffer, name: string, encoding = detect(raw), fallbackCRLF = false) {
  const text = read(raw, encoding);
  if (text === undefined) throw Error(name + ' は文字コードを安全に判定できません。');
  if (/\r(?!\n)/.test(text) || (text.includes('\r') && /(?<!\r)\n/.test(text)))
    throw Error(name + ' の改行形式が混在、または非対応です。');
  return {
    name,
    raw,
    encoding,
    crlf: text.includes('\n') ? text.includes('\r') : fallbackCRLF,
    body: normalize(text),
  };
}
export type Source = ReturnType<typeof decode>;

export function encode(source: Source, body: string, encoding = source.encoding) {
  const text = source.crlf ? body.replaceAll('\n', '\r\n') : body;
  const { codec, prefix, label } = formats[encoding];
  const bytes = Buffer.concat([Buffer.from(prefix, 'hex'), iconv.encode(text, codec, { addBOM: false })]);
  if (read(bytes, encoding) !== text || body.includes('\r') || (!prefix && body.startsWith('\ufeff'))) {
    const bad = Array.from(body).find((c) => iconv.decode(iconv.encode(c, codec), codec) !== c);
    throw Error(
      source.name +
        ' は ' +
        label +
        ' で保存できません。' +
        (bad ? '「' + bad + '」' : '') +
        ' 文字コードの統一で UTF-8 を選べます。',
    );
  }
  return bytes;
}
