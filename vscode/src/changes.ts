import { Source } from './encoding';

export interface ChapterChange {
  name: string;
  before?: Source;
  disk?: Source;
  applied: boolean;
}

export function changeLabel(change: ChapterChange, body?: string) {
  if (!change.disk) return '外部削除';
  if (!change.before) return '外部追加';
  if (change.applied) return '外部反映済';
  return body !== change.before.body && body !== change.disk.body ? '競合' : '外部変更';
}

// Keep one immutable comparison per chapter. Source objects in the live
// session are updated in place after saves, so retain copies here.
export function collectChanges(
  previous: Map<string, ChapterChange>,
  sources: Source[],
  next: Source[],
  applied: boolean,
) {
  const old = new Map(sources.map((s) => [s.name, s]));
  const disk = new Map(next.map((s) => [s.name, s]));
  const result = new Map<string, ChapterChange>();
  for (const [name, change] of previous) if (change.applied) result.set(name, change);
  for (const name of new Set([...old.keys(), ...disk.keys()])) {
    const before = old.get(name),
      after = disk.get(name);
    if (before && after && before.raw.equals(after.raw)) continue;
    const prior = previous.get(name);
    if (
      prior &&
      prior.applied === applied &&
      prior.before?.raw === before?.raw &&
      (after ? prior.disk?.raw.equals(after.raw) : !prior.disk)
    ) {
      result.set(name, prior);
    } else result.set(name, { name, before: before && { ...before }, disk: after && { ...after }, applied });
  }
  return result;
}
