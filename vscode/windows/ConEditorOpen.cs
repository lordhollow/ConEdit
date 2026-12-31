using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Linq;
using System.Reflection;

// Windows Explorer supplies a single file name. Pass only encoded data to VS Code.
internal static class ConEditorOpen
{
    // Keep the original paths so existing SendTo links can be upgraded in place.
    internal static int Manage(string action, string sendTo, string directory, string source)
    {
        if (String.IsNullOrEmpty(sendTo) || String.IsNullOrEmpty(directory) || !Directory.Exists(sendTo))
            return 3;
        string link = Path.Combine(sendTo, "ConEditor.lnk");
        string target = Path.Combine(directory, "ConEditorOpen.exe");
        bool linked = File.Exists(link);
        bool installed = File.Exists(target);
        if (Directory.Exists(link) || Directory.Exists(target)) return 4;
        bool current = installed && File.ReadAllBytes(source).SequenceEqual(File.ReadAllBytes(target));
        if (!linked && installed && !current) return 4;
        if (linked || action == "--install")
        {
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            dynamic shortcut = shell.CreateShortcut(link);
            if (linked && (!String.Equals(shortcut.TargetPath, target, StringComparison.OrdinalIgnoreCase) ||
                !String.IsNullOrEmpty(shortcut.Arguments))) return 4;

            if (action == "--install")
            {
                Directory.CreateDirectory(directory);
                string temp = Path.Combine(directory, Guid.NewGuid().ToString() + ".tmp");
                try
                {
                    File.Copy(source, temp);
                    if (installed) File.Replace(temp, target, null);
                    else File.Move(temp, target);
                }
                finally { File.Delete(temp); }
                if (!linked)
                {
                    shortcut.TargetPath = target;
                    shortcut.Arguments = "";
                    shortcut.WorkingDirectory = directory;
                    shortcut.Description = "Open in ConEditor for VS Code";
                    shortcut.Save();
                }
                return 0;
            }
        }
        if (action == "--remove")
        {
            if (linked) File.Delete(link);
            if (installed) File.Delete(target);
            return 0;
        }
        if (!linked && !installed) return 0;
        if (linked && current) return 10;
        return 11;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 1) return 2;
        if (args[0] == "--status" || args[0] == "--install" || args[0] == "--remove")
        {
            try
            {
                return Manage(args[0], Environment.GetFolderPath(Environment.SpecialFolder.SendTo),
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ConEditor"),
                    Assembly.GetExecutingAssembly().Location);
            }
            catch (Exception) { return 3; }
        }
        if (!Path.IsPathRooted(args[0])) return 2;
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
