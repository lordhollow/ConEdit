import * as v from 'vscode';
import { randomUUID } from 'node:crypto';
import { Binder } from './core';

interface Session {
    binder: Binder;
    uri: v.Uri;
    time: number;
    saved: string;
    save: (bodies: string[]) => Promise<void>;
}

export function activate(context: v.ExtensionContext) {
    const sessions = new Map<string, Session>();
    const events = new v.EventEmitter<v.FileChangeEvent[]>();
    const border = v.window.createTextEditorDecorationType({
        isWholeLine: true, fontWeight: 'bold',
        backgroundColor: new v.ThemeColor('editor.rangeHighlightBackground'),
        color: new v.ThemeColor('textLink.foreground')
    });
    const status = v.window.createStatusBarItem(v.StatusBarAlignment.Left, 20);
    function refresh() {
        status.hide();
        for (const editor of v.window.visibleTextEditors) {
            const s = sessions.get(editor.document.uri.toString());
            if (!s) continue;
            const { spans, chapters, blocked } = s.binder;
            editor.setDecorations(border, blocked ? [] : spans.map(span =>
                editor.document.lineAt(editor.document.positionAt(span.header)).range));
            if (editor !== v.window.activeTextEditor) continue;
            const pos = editor.document.offsetAt(editor.selection.active);
            const index = spans.findLastIndex(span => span.header <= pos);
            status.text = blocked ? '$(warning) 境界エラー・保存停止' :
                '$(files) ' + chapters[index].name + '  ' + (index+1) + '/' + chapters.length;
            status.show();
        }
    }
    function session(uri: v.Uri) {
        const s = sessions.get(uri.toString());
        if (!s) throw v.FileSystemError.FileNotFound('ConEditor で開き直してください。');
        return s;
    }
    const deny = (): never => { throw v.FileSystemError.NoPermissions(); };
    context.subscriptions.push(events, border, status,
        v.workspace.registerFileSystemProvider('conedit', {
            onDidChangeFile: events.event,
            watch: () => new v.Disposable(()=>{}),
            stat(uri) {
                const s = session(uri);
                return {type:v.FileType.File, ctime:0, mtime:s.time, size:Buffer.byteLength(s.saved)};
            },
            readFile: uri => Buffer.from(session(uri).saved),
            async writeFile(uri, data) {
                const s = session(uri);
                const text = Buffer.from(data).toString('utf8');
                const bodies = s.binder.verify(text);
                await s.save(bodies);
                s.saved = text;
                s.time = Math.max(Date.now(), s.time + 1);
                events.fire([{type:v.FileChangeType.Changed, uri}]);
            },
            readDirectory:deny, createDirectory:deny, delete:deny, rename:deny
        }, {isCaseSensitive:true}),
        v.workspace.onDidChangeTextDocument(({document, contentChanges}) => {
            const s = sessions.get(document.uri.toString());
            if (!s) return;
            const blocked = s.binder.blocked;
            if (s.binder.change(contentChanges, document.getText()) && !blocked)
                void v.window.showWarningMessage('ConEditor: 境界を変更したため保存を停止しました。元に戻してください。');
            refresh();
        }),
        v.window.onDidChangeActiveTextEditor(refresh),
        v.window.onDidChangeTextEditorSelection(refresh),
        v.commands.registerCommand('coneditor.rescue', async () => {
            const doc = v.window.activeTextEditor?.document;
            if (doc?.uri.scheme === 'conedit')
                await v.window.showTextDocument(await v.workspace.openTextDocument({content:doc.getText()}));
        })
    );

    async function show(binder: Binder, save: Session['save'], title: string, index = 0) {
        const uri = v.Uri.from({scheme:'conedit',path:'/'+randomUUID()+'/'+title+'.txt'});
        const s = {uri, binder, save, saved:binder.text, time:Date.now()};
        sessions.set(uri.toString(), s);
        const doc = await v.workspace.openTextDocument(uri);
        const p = doc.positionAt(binder.spans[index].start);
        await v.window.showTextDocument(doc, {preview:false, selection:new v.Range(p,p)});
        refresh();
        return s;
    }
    if (context.extensionMode !== v.ExtensionMode.Production) {
        context.subscriptions.push(v.commands.registerCommand('coneditor.sample', () =>
            show(new Binder(['一章','','三章'].map((body,i)=>({name:i+'.txt',body}))),
                async ()=>{}, 'Sample')));
    }
}
