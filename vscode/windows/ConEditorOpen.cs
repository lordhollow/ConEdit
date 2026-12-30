using System;
using System.Diagnostics;
using System.IO;
using System.Text;

// Windows Explorer supplies a single file name. Pass only encoded data to VS Code.
internal static class ConEditorOpen
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 1 || !Path.IsPathRooted(args[0])) return 2;
        var ext = Path.GetExtension(args[0]);
        if (!Directory.Exists(args[0]) && !(File.Exists(args[0]) &&
            (String.Equals(ext, ".txt", StringComparison.OrdinalIgnoreCase) ||
             String.Equals(ext, ".md", StringComparison.OrdinalIgnoreCase)))) return 2;
        var file = Path.GetFullPath(args[0]);
        if (file.Length < 4 || file[1] != ':' || file[2] != '\\') return 2;
        var payload = Convert.ToBase64String(Encoding.UTF8.GetBytes(file))
            .TrimEnd('=').Replace('+', '-').Replace('/', '_');
        try
        {
            Process.Start(new ProcessStartInfo("vscode://lordhollow.coneditor/open?" + payload)
                { UseShellExecute = true });
            return 0;
        }
        catch (System.ComponentModel.Win32Exception) { return 1; }
    }
}
