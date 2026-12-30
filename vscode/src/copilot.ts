import * as v from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Binder } from './core';
import { nextName, validateName } from './chapters';
import { Manuscript, page, plan, Plan, Request } from './manuscript';

interface State extends Manuscript {
  editor: v.TextEditor;
  doc: v.TextDocument;
  s: { binder: Binder };
  folder: string;
  input: string;
}
// Restored tabs can reuse the same URI and document version after reopening.
const instances = new WeakMap<v.TextDocument, string>();
function revision(state: State) {
  if (!instances.has(state.doc)) instances.set(state.doc, randomUUID());
  const hash = createHash('sha256');
  hash.update(
    JSON.stringify([
      instances.get(state.doc),
      state.doc.version,
      state.sources.map((s) => [s.name, s.encoding, s.crlf]),
    ]),
  );
  return hash.digest('hex').slice(0, 24);
}
function preview(state: State, proposal: Plan) {
  const old = state.sources.map((s) => s.name);
  const original = new Map(old.map((name, i) => [name, state.bodies[i]]));
  const render = (names: string[], after: boolean) => {
    const order = proposal.structure
      ? names.map((name, i) => String(i + 1) + '  ' + name).join('\n') + '\n\n'
      : '';
    return (
      order +
      names
        .filter((name) => proposal.changes.has(name))
        .map(
          (name) =>
            '【' + name + '】\n' + ((after ? proposal.changes.get(name) : undefined) ?? original.get(name)),
        )
        .join('\n\n')
    );
  };
  return [render(old, false), render(proposal.names, true)];
}
async function edit(state: State, proposal: Plan) {
  const edits = state.sources.flatMap(({ name }, i) => {
    const body = proposal.changes.get(name);
    if (body === undefined || state.bodies[i] === body) return [];
    const { start, end } = state.s.binder.spans[i];
    return [{ i, body, range: new v.Range(state.doc.positionAt(start), state.doc.positionAt(end)) }];
  });
  if (!edits.length) return;
  const ok = await state.editor.edit(
    (builder) => {
      for (const e of edits) builder.replace(e.range, e.body);
    },
    { undoStopBefore: true, undoStopAfter: true },
  );
  if (!ok || state.s.binder.blocked || edits.some((e) => state.s.binder.body(e.i) !== e.body))
    throw Error('本文を反映できませんでした。結合タブを確認してください。');
}
export function installTools<T extends State>(
  context: v.ExtensionContext,
  active: () => T,
  validate: (state: T) => void,
  checkpoint: (state: T) => void,
  restructure: (state: T, proposal: Plan) => Promise<v.TextEditor | undefined>,
) {
  const snapshots = new Map<string, string>();
  const scheme = 'conedit-proposal';
  const stale = '結合タブまたは内容が変わりました。章一覧を再取得してください。';
  let reviewing = false;
  context.subscriptions.push(
    v.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent(uri) {
        return snapshots.get(uri.toString());
      },
    }),
  );
  let testDecision: boolean | undefined;
  if (context.extensionMode === v.ExtensionMode.Test)
    context.subscriptions.push(
      v.commands.registerCommand('coneditor.testDecision', (accept: boolean) => {
        testDecision = accept;
      }),
    );

  async function approve(state: T, proposal: Plan, token: v.CancellationToken) {
    const id = randomUUID();
    const [before, after] = preview(state, proposal).map((text, i) => {
      const uri = v.Uri.from({ scheme, path: '/' + id + '/' + (i ? '変更案' : '現在') + '.txt' });
      snapshots.set(uri.toString(), text);
      return uri;
    });
    const structure = proposal.structure;
    const summary = structure
      ? (structure.added
          ? (proposal.changes.size > 1 ? state.sources[structure.index].name + ' を分割し、' : '') +
            structure.added +
            ' を ' +
            (structure.position + 1) +
            ' 番目に作成'
          : state.sources[structure.index].name + ' を ' + (structure.position + 1) + ' 番目に移動') +
        '（ファイル・章順を直ちに更新。構成変更は Undo 対象外）'
      : proposal.changes.size + ' 章の本文を一括編集';
    const done = new v.EventEmitter<void>();
    const cancelled = new Promise<boolean>((resolve) => done.event(() => resolve(false)));
    const cancel = token.onCancellationRequested(() => done.fire());
    const closed = v.window.tabGroups.onDidChangeTabs((e) => {
      if (
        e.closed.some(
          (t) => t.input instanceof v.TabInputTextDiff && t.input.modified.toString() === after.toString(),
        )
      )
        done.fire();
    });
    try {
      await v.commands.executeCommand(
        'vscode.diff',
        before,
        after,
        'ConEdit 変更案 · ' + path.basename(state.folder),
        { preview: false },
      );
      if (token.isCancellationRequested) return false;
      if (testDecision !== undefined) {
        const answer = testDecision;
        testDecision = undefined;
        return answer;
      }
      const accept = '一括承認';
      return await Promise.race([
        cancelled,
        v.window
          .showInformationMessage(
            'ConEditor  ' +
              state.input +
              '  ' +
              summary +
              '。本文には VS Code の自動保存設定が適用されます。',
            accept,
            '却下',
          )
          .then((answer) => answer === accept),
      ]);
    } finally {
      closed.dispose();
      cancel.dispose();
      done.dispose();
      snapshots.delete(before.toString());
      snapshots.delete(after.toString());
      const tab = v.window.tabGroups.all
        .flatMap((g) => g.tabs)
        .find(
          (t) => t.input instanceof v.TabInputTextDiff && t.input.modified.toString() === after.toString(),
        );
      if (tab) await v.window.tabGroups.close(tab, true);
    }
  }

  async function run(action: string, input: Request, token: v.CancellationToken) {
    if (token.isCancellationRequested) throw new v.CancellationError();
    const state = active();
    const rev = revision(state);
    if ((action !== 'listChapters' || input.revision !== undefined) && input.revision !== rev)
      throw Error(stale);
    if (['listChapters', 'readChapter', 'search'].includes(action))
      return { revision: rev, ...page(action, state, input) };
    if (reviewing) throw Error('確認中の変更案があります。');
    if (action !== 'editChapters' && state.doc.isDirty)
      throw Error('章の構成を変える前に結合タブを保存してください。');
    const proposal = plan(action, state, input, () => {
      const anchor = fs.statSync(state.input).isFile() ? path.basename(state.input) : undefined;
      const names = state.sources.map((s) => s.name);
      const added = nextName(state.folder, names, anchor);
      const error = validateName(added, state.folder, path.extname(names[0]), anchor);
      if (error) throw Error(error);
      return added;
    });
    validate(state);
    reviewing = true;
    try {
      if (!(await approve(state, proposal, token))) return { approved: false };
      if (state.doc.isClosed || token.isCancellationRequested) throw new v.CancellationError();
      await v.window.showTextDocument(state.doc, { viewColumn: state.editor.viewColumn, preview: false });
      let current = active();
      if (current.doc !== state.doc || revision(current) !== rev) throw Error(stale);
      validate(current);
      if (token.isCancellationRequested) throw new v.CancellationError();
      checkpoint(current);
      if (proposal.structure) {
        const expected = new Map(state.sources.map((s, i) => [s.name, state.bodies[i]]));
        const editor = await restructure(current, proposal);
        current = active();
        if (
          !editor ||
          current.editor !== editor ||
          current.doc.isDirty ||
          current.sources.length !== proposal.names.length ||
          current.sources.some(
            (s, i) => s.name !== proposal.names[i] || current.bodies[i] !== (expected.get(s.name) ?? ''),
          )
        )
          throw Error('章構成の変更後に本文が変わったため、追加入力を中止しました。');
        validate(current);
      }
      await edit(current, proposal);
      return {
        approved: true,
        changed: [...proposal.changes.keys()],
        structure: proposal.structure,
        newRevision: revision(current),
      };
    } finally {
      reviewing = false;
    }
  }
  for (const action of [
    'listChapters',
    'readChapter',
    'search',
    'editChapters',
    'addChapter',
    'moveChapter',
    'splitChapter',
  ]) {
    context.subscriptions.push(
      v.lm.registerTool<Request>('coneditor_' + action, {
        async invoke({ input }, token) {
          const result = await run(action, input, token);
          return new v.LanguageModelToolResult([new v.LanguageModelTextPart(JSON.stringify(result))]);
        },
      }),
    );
  }
}
