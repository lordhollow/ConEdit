import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { encode, Source } from './encoding';
import { Binder, ordered, series, SortOrder } from './core';
import { OrderFormat, orderFormat, orderSnapshot, readOrder, validOrderEntry } from './io';

export function nextName(folder: string, names: string[], anchor?: string) {
  const ext = path.extname(names[0]);
  const key = series(anchor ?? '');
  let [pre, suf] = key ?? ['file_', ext];
  let next = 1n,
    width = 1;
  const config = path.join(folder, 'binderConfig.xml');
  if (fs.existsSync(config)) {
    const xml = fs.readFileSync(config, 'utf8');
    if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true)
      throw Error('binderConfig.xml を確認してください。');
    const pattern = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '',
      trimValues: false,
    }).parse(xml).BinderConfigulation?.NewFilePattern;
    if (pattern) {
      const prefix = pattern.pre ?? 'file_',
        suffix = (pattern.suf ?? '') + ext;
      if (!key || (prefix === pre && suffix === suf)) {
        pre = prefix;
        suf = suffix;
        if (/^\d+$/.test(pattern.min)) next = BigInt(pattern.min);
      }
    }
  }
  for (const n of names) {
    if (!n.startsWith(pre) || !n.endsWith(suf)) continue;
    const digits = n.slice(pre.length, -suf.length);
    if (!/^\d+$/.test(digits)) continue;
    if (digits.startsWith('0')) width = Math.max(width, digits.length);
    if (BigInt(digits) >= next) next = BigInt(digits) + 1n;
  }
  return pre + String(next).padStart(width, '0') + suf;
}

export function validateName(name: string, folder: string, ext: string, anchor?: string) {
  if (
    !name.trim() ||
    /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name) ||
    path.extname(name).toLowerCase() !== ext.toLowerCase()
  )
    return '使用可能な ' + ext + ' のファイル名を入力してください。';
  if (anchor && !ordered([name], [], anchor).length) return '開いている連番と同じ形式にしてください。';
  if (fs.existsSync(path.join(folder, name))) return '同名ファイルが存在します。';
}

export function selectedChapters(binder: Binder, ranges: { from: number; to: number }[]) {
  const selected = new Set<number>();
  for (const { from, to } of ranges) {
    if (from === to) continue;
    binder.spans.forEach(({ start, end }, i) => {
      if ((from < end || (start === end && from === start)) && start < to) selected.add(i);
    });
  }
  return selected;
}

export function moved(names: string[], from: number, to: number) {
  if (![from, to].every((i) => Number.isInteger(i) && i >= 0 && i < names.length))
    throw Error('移動先が範囲外です。');
  const result = names.slice();
  result.splice(to, 0, ...result.splice(from, 1));
  return result;
}

// Fill only slots belonging to this group. Keep unrelated and missing entries.
export function mergeOrder(order: string[], old: string[], next: string[]) {
  const keys = new Set(old.map((n) => n.toUpperCase()));
  const seen = new Set<string>();
  const slots = [...order, ...old].filter((name) => {
    const key = name.toUpperCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const last = slots.findLastIndex((n) => keys.has(n.toUpperCase()));
  let index = 0;
  return slots.flatMap((name, i) => {
    if (!keys.has(name.toUpperCase())) return [name];
    return i === last ? next.slice(index) : [next[index++]];
  });
}

function xmlBytes(names: string[]) {
  const escape = (n: string) => n.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return Buffer.from(
    [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<ArrayOfString xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">',
      ...names.map((n) => '  <string>' + escape(n) + '</string>'),
      '</ArrayOfString>',
      '',
    ].join('\r\n'),
  );
}

export function orderBytes(names: string[], format: OrderFormat) {
  if (!names.every(validOrderEntry)) throw Error('変換できないファイル名があります。');
  if (format === 'xml') return xmlBytes(names);
  return Buffer.from(JSON.stringify(names, null, 2) + '\n');
}
function replaceOrder(file: string, tmp: string, original?: Buffer) {
  if (original) {
    if (!orderSnapshot(file)?.equals(original)) throw Error(path.basename(file) + ' が変更されました。');
    fs.renameSync(tmp, file);
  } else fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL);
}

// Snapshot both files before the confirmation dialog. Never delete the source.
export function prepareMigration(
  folder: string,
  source: OrderFormat,
  target: OrderFormat,
  names: string[],
  anchor?: string,
  sortOrder?: SortOrder,
) {
  const from = path.join(folder, 'order.' + source),
    to = path.join(folder, 'order.' + target);
  const before = orderSnapshot(from),
    original = orderSnapshot(to);
  if (source === target && original) throw Error('既にこの形式を使用しています。');
  const order = readOrder(folder, source);
  if (JSON.stringify(ordered(names, order, anchor, sortOrder)) !== JSON.stringify(names))
    throw Error('章順が変更されました。開き直してください。');
  const bytes = orderBytes(before ? order : names, target);
  return {
    overwrite: !!original,
    write() {
      const now = orderSnapshot(from);
      if (before ? !now?.equals(before) : now) throw Error('変換元が変更されました。');
      const tmp = path.join(folder, '.conedit-' + randomUUID() + '.tmp');
      try {
        fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: true });
        replaceOrder(to, tmp, original);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    },
  };
}

export function changeOrder(
  folder: string,
  old: string[],
  next: string[],
  anchor?: string,
  added?: string,
  format: OrderFormat = orderFormat(folder),
  template?: Source,
  sortOrder?: SortOrder,
) {
  const expected = added ? [...old, added] : old;
  if (
    !old.length ||
    new Set(expected).size !== expected.length ||
    JSON.stringify([...next].sort()) !== JSON.stringify([...expected].sort())
  )
    throw Error('章の構成が一致しません。');
  if (added) {
    const error = validateName(added, folder, path.extname(old[0]), anchor);
    if (error) throw Error(error);
  }
  const file = path.join(folder, 'order.' + format);
  const original = orderSnapshot(file);
  const order = readOrder(folder, format);
  const names = fs
    .readdirSync(folder, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);
  if (JSON.stringify(ordered(names, order, anchor, sortOrder)) !== JSON.stringify(old))
    throw Error('章の構成が変化しました。開き直してください。');
  const update = JSON.stringify(ordered(expected, order, anchor, sortOrder)) !== JSON.stringify(next);
  const tmp = path.join(folder, '.conedit-' + randomUUID() + '.tmp');
  const target = added ? path.join(folder, added) : undefined;
  const initial = target && template ? encode(template, '') : Buffer.alloc(0);
  let created: fs.BigIntStats | undefined;
  try {
    if (update) {
      const merged = mergeOrder(
        order.filter((n) => !added || n.toUpperCase() !== added.toUpperCase()),
        old,
        next,
      );
      fs.writeFileSync(tmp, orderBytes(merged, format), { flag: 'wx', flush: true });
    }
    if (target) {
      const fd = fs.openSync(target, 'wx');
      try {
        created = fs.fstatSync(fd, { bigint: true });
        if (initial.length) {
          fs.writeFileSync(fd, initial);
          fs.fsyncSync(fd);
        }
      } finally {
        fs.closeSync(fd);
      }
    }
    if (update) {
      replaceOrder(file, tmp, original);
    }
  } catch (error) {
    if (target && created && fs.existsSync(target)) {
      const now = fs.lstatSync(target, { bigint: true });
      if (
        now.ino === created.ino &&
        now.dev === created.dev &&
        now.size <= BigInt(initial.length) &&
        now.isFile() &&
        initial.subarray(0, Number(now.size)).equals(fs.readFileSync(target))
      )
        fs.unlinkSync(target);
    }
    throw error;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
