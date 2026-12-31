import * as v from 'vscode';
import { execFile } from 'node:child_process';

function run(helper: string, action: '--status' | '--install' | '--remove'): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile(helper, [action], { windowsHide: true, timeout: 15000 }, (error) => {
      if (!error) return resolve(0);
      if (error.code === 4)
        return reject(
          Error('「送る」にある同名のショートカット、または既存の起動プログラムを確認してください。'),
        );
      if (action === '--status' && (error.code === 10 || error.code === 11)) return resolve(error.code);
      reject(
        Error(
          '「送る」を変更できません。Windows のアクセス権と拡張機能のインストール状態を確認してください。' +
            String(error.code),
        ),
      );
    });
  });
}

export function installSendTo(context: v.ExtensionContext) {
  if (process.platform !== 'win32') return;
  const helper = context.asAbsolutePath('dist/ConEditorOpen.exe');
  let busy = false;
  async function configure(remove: boolean) {
    if (busy) return;
    busy = true;
    try {
      const status = await run(helper, '--status');
      if ((!remove && status === 10) || (remove && status === 0)) {
        void v.window.showInformationMessage(
          remove ? 'ConEditor は「送る」に登録されていません。' : 'ConEditor は「送る」に登録済みです。',
        );
        return;
      }
      const action = remove ? '解除' : status === 11 ? '更新' : '登録';
      const answer = await v.window.showInformationMessage(
        remove
          ? 'Windows の「送る」から ConEditor を解除しますか？'
          : 'Windows の「送る」に ConEditor を' + action + 'しますか？',
        {
          modal: true,
          detail: remove
            ? '現在のユーザーの「送る」からショートカットと専用の起動プログラムを削除します。'
            : '現在のユーザーの「送る」に ConEditor.lnk を登録し、起動プログラムを %LOCALAPPDATA%\\ConEditor に配置します。',
        },
        action,
      );
      if (answer !== action) return;
      await run(helper, remove ? '--remove' : '--install');
      void v.window.showInformationMessage(
        remove
          ? 'ConEditor を「送る」から解除しました。'
          : '登録しました。エクスプローラーで右クリック → 送る → ConEditor を選んでください。',
      );
    } catch (error) {
      void v.window.showErrorMessage('ConEditor: ' + String(error));
    } finally {
      busy = false;
    }
  }
  context.subscriptions.push(
    v.commands.registerCommand('coneditor.registerSendTo', () => configure(false)),
    v.commands.registerCommand('coneditor.unregisterSendTo', () => configure(true)),
  );
}
