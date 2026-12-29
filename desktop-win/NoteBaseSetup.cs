using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

#if PORTAL_COORDINATOR
[assembly: AssemblyTitle("NoteBase Coordinator Setup")]
[assembly: AssemblyDescription("Installer for NoteBase Coordinator Desktop App")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
#elif PORTAL_ADMIN
[assembly: AssemblyTitle("NoteBase Admin Setup")]
[assembly: AssemblyDescription("Installer for NoteBase Admin Desktop App")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
#else
[assembly: AssemblyTitle("NoteBase Setup")]
[assembly: AssemblyDescription("Installer for NoteBase Desktop App")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]
#endif
[assembly: AssemblyCompany("NoteBase")]
[assembly: AssemblyProduct("NoteBase Desktop Installer")]
[assembly: AssemblyCopyright("Copyright (c) NoteBase")]
[assembly: ComVisible(false)]

namespace NoteBaseSetup
{
    internal static class SetupMeta
    {
#if PORTAL_COORDINATOR
        public const string PortalKey = "Coordinator";
        public const string AppTitle = "NoteBase Coordinator";
        public const string Subtitle = "Branch Coordinator Upload & Management Desktop App";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/coordinator";
        public const string AppExeName = "NoteBase-Coordinator.exe";
        public const string ShortcutName = "NoteBase Coordinator.lnk";
        public const string UninstallKeyName = "NoteBaseCoordinatorDesktop";
        public const string Version = "1.0.0";
#elif PORTAL_ADMIN
        public const string PortalKey = "Admin";
        public const string AppTitle = "NoteBase Admin";
        public const string Subtitle = "Administrator Portal Desktop App";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/admin";
        public const string AppExeName = "NoteBase-Admin.exe";
        public const string ShortcutName = "NoteBase Admin.lnk";
        public const string UninstallKeyName = "NoteBaseAdminDesktop";
        public const string Version = "1.0.0";
#else
        public const string PortalKey = "Student";
        public const string AppTitle = "NoteBase";
        public const string Subtitle = "Student Notes, PYQs, Slides & Lectures Desktop App";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/";
        public const string AppExeName = "NoteBase-Student.exe";
        public const string ShortcutName = "NoteBase.lnk";
        public const string UninstallKeyName = "NoteBaseStudentDesktop";
        public const string Version = "1.1.0";
#endif
        public const string ResourceLauncher = "NoteBase.Launcher.exe";
        public const string ResourceIcon = "NoteBase.app.ico";
    }

    internal static class InstallerCore
    {
        public static string GetDefaultInstallDir()
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(local, "NoteBase", SetupMeta.PortalKey);
        }

        public static string GetDesktopShortcutPath()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                SetupMeta.ShortcutName
            );
        }

        public static string GetStartMenuDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                "NoteBase"
            );
        }

        public static string GetStartMenuShortcutPath()
        {
            return Path.Combine(GetStartMenuDir(), SetupMeta.ShortcutName);
        }

        public static bool VerifyEmbeddedResources(out string error)
        {
            var asm = Assembly.GetExecutingAssembly();
            using (Stream launcherStream = asm.GetManifestResourceStream(SetupMeta.ResourceLauncher))
            using (Stream iconStream = asm.GetManifestResourceStream(SetupMeta.ResourceIcon))
            {
                if (launcherStream == null || launcherStream.Length == 0)
                {
                    error = "Embedded launcher resource is missing.";
                    return false;
                }
                if (iconStream == null || iconStream.Length == 0)
                {
                    error = "Embedded icon resource is missing.";
                    return false;
                }
            }
            error = null;
            return true;
        }

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        private static HashSet<uint> FindPortalBrowserPids(string webProfileDir)
        {
            var pids = new HashSet<uint>();
            if (string.IsNullOrEmpty(webProfileDir)) return pids;
            string normalizedProfile = Path.GetFullPath(webProfileDir).TrimEnd(Path.DirectorySeparatorChar);
            try
            {
                using (var searcher = new ManagementObjectSearcher(
                    "SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='msedge.exe' OR Name='chrome.exe' OR Name='brave.exe'"))
                using (ManagementObjectCollection results = searcher.Get())
                {
                    foreach (ManagementObject obj in results)
                    {
                        try
                        {
                            string cmd = obj["CommandLine"] as string;
                            if (!string.IsNullOrEmpty(cmd)
                                && cmd.IndexOf(normalizedProfile, StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                object pidObj = obj["ProcessId"];
                                if (pidObj != null)
                                {
                                    pids.Add(Convert.ToUInt32(pidObj));
                                }
                            }
                        }
                        catch { }
                        finally { try { obj.Dispose(); } catch { } }
                    }
                }
            }
            catch { }
            return pids;
        }

        private static void ClosePortalBrowserWindows(bool includeCompanionWindows)
        {
            const uint WM_CLOSE = 0x0010;
            string webProfileDir = Path.Combine(GetDefaultInstallDir(), "WebProfile");
            HashSet<uint> portalPids = FindPortalBrowserPids(webProfileDir);
            bool closedAny = false;
            try
            {
                EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
                {
                    if (!IsWindowVisible(hWnd)) return true;
                    var cls = new StringBuilder(128);
                    GetClassName(hWnd, cls, cls.Capacity);
                    if (!cls.ToString().StartsWith("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase)) return true;
                    uint wPid = 0;
                    GetWindowThreadProcessId(hWnd, out wPid);
                    if (portalPids.Count > 0 && wPid > 0 && portalPids.Contains(wPid))
                    {
                        PostMessage(hWnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                        closedAny = true;
                        return true;
                    }
                    if (portalPids.Count == 0 || includeCompanionWindows)
                    {
                        int len = GetWindowTextLength(hWnd);
                        if (len <= 0) return true;
                        var sb = new StringBuilder(len + 1);
                        GetWindowText(hWnd, sb, sb.Capacity);
                        string title = sb.ToString();
                        if (!string.IsNullOrEmpty(SetupMeta.AppTitle)
                            && title.IndexOf(SetupMeta.AppTitle, StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            PostMessage(hWnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                            closedAny = true;
                        }
                    }
                    return true;
                }, IntPtr.Zero);

                if (closedAny)
                {
                    for (int wait = 0; wait < 12; wait++)
                    {
                        Thread.Sleep(350);
                        if (FindPortalBrowserPids(webProfileDir).Count == 0) break;
                    }
                    foreach (uint remPid in FindPortalBrowserPids(webProfileDir))
                    {
                        try
                        {
                            using (Process bp = Process.GetProcessById((int)remPid))
                            {
                                bp.Kill();
                                bp.WaitForExit(1500);
                            }
                        }
                        catch { }
                    }
                }
            }
            catch { }
        }

        private static void StopRunningLauncherProcesses(bool includeCompanionWindows = false)
        {
            ClosePortalBrowserWindows(includeCompanionWindows);
            try
            {
                string installDir = Path.GetFullPath(GetDefaultInstallDir()).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                string procName = Path.GetFileNameWithoutExtension(SetupMeta.AppExeName);
                if (string.IsNullOrEmpty(procName)) return;
                foreach (Process p in Process.GetProcessesByName(procName))
                {
                    try
                    {
                        if (p.Id == Process.GetCurrentProcess().Id) continue;
                        string exePath = "";
                        try { exePath = p.MainModule != null ? Path.GetFullPath(p.MainModule.FileName) : ""; } catch { }
                        if (string.IsNullOrEmpty(exePath) || !exePath.StartsWith(installDir, StringComparison.OrdinalIgnoreCase))
                        {
                            continue;
                        }
                        try { p.CloseMainWindow(); } catch { }
                        if (!p.WaitForExit(1500))
                        {
                            try { p.Kill(); } catch { }
                            p.WaitForExit(2000);
                        }
                    }
                    catch { }
                    finally { try { p.Dispose(); } catch { } }
                }
            }
            catch { }
        }

        public static string Install(bool createDesktopShortcut, bool createStartMenuShortcut)
        {
            string installDir = GetDefaultInstallDir();
            Directory.CreateDirectory(installDir);
            StopRunningLauncherProcesses();

            string appExePath = Path.Combine(installDir, SetupMeta.AppExeName);
            string iconPath = Path.Combine(installDir, "app.ico");
            string uninstallExePath = Path.Combine(installDir, "Uninstall.exe");

            ExtractResource(SetupMeta.ResourceLauncher, appExePath);
            ExtractResource(SetupMeta.ResourceIcon, iconPath);

            string selfExe = Assembly.GetExecutingAssembly().Location;
            if (!string.IsNullOrEmpty(selfExe) && File.Exists(selfExe) &&
                !string.Equals(Path.GetFullPath(selfExe), Path.GetFullPath(uninstallExePath), StringComparison.OrdinalIgnoreCase))
            {
                File.Copy(selfExe, uninstallExePath, true);
            }

            if (createDesktopShortcut)
            {
                CreateShortcut(GetDesktopShortcutPath(), appExePath, installDir, iconPath, SetupMeta.Subtitle);
            }

            if (createStartMenuShortcut)
            {
                Directory.CreateDirectory(GetStartMenuDir());
                CreateShortcut(GetStartMenuShortcutPath(), appExePath, installDir, iconPath, SetupMeta.Subtitle);
            }

            RegisterUninstallEntry(installDir, iconPath, uninstallExePath, appExePath);
            return appExePath;
        }

        public static void Uninstall(bool removeProfileData)
        {
            StopRunningLauncherProcesses(true);
            try
            {
                string desktopShortcut = GetDesktopShortcutPath();
                if (File.Exists(desktopShortcut)) File.Delete(desktopShortcut);
            }
            catch { }

            try
            {
                string startShortcut = GetStartMenuShortcutPath();
                if (File.Exists(startShortcut)) File.Delete(startShortcut);

                string startDir = GetStartMenuDir();
                if (Directory.Exists(startDir) && Directory.GetFileSystemEntries(startDir).Length == 0)
                {
                    Directory.Delete(startDir, false);
                }
            }
            catch { }

            try
            {
                using (RegistryKey uninstallRoot = Registry.CurrentUser.OpenSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Uninstall", true))
                {
                    if (uninstallRoot != null)
                    {
                        uninstallRoot.DeleteSubKeyTree(SetupMeta.UninstallKeyName, false);
                    }
                }
            }
            catch { }

            string installDir = GetDefaultInstallDir();
            string appExePath = Path.Combine(installDir, SetupMeta.AppExeName);
            string iconPath = Path.Combine(installDir, "app.ico");
            string uninstallExePath = Path.Combine(installDir, "Uninstall.exe");
            string bridgeMetaPath = Path.Combine(installDir, "cache-bridge.json");
            string selfExe = Assembly.GetExecutingAssembly().Location ?? "";
            bool runningInstalledUninstall = !string.IsNullOrEmpty(selfExe)
                && string.Equals(Path.GetFullPath(selfExe), Path.GetFullPath(uninstallExePath), StringComparison.OrdinalIgnoreCase);
            try
            {
                if (File.Exists(appExePath)) File.Delete(appExePath);
                if (File.Exists(iconPath)) File.Delete(iconPath);
                if (File.Exists(bridgeMetaPath)) File.Delete(bridgeMetaPath);
                if (!runningInstalledUninstall && File.Exists(uninstallExePath)) File.Delete(uninstallExePath);
                if (removeProfileData)
                {
                    string webProfile = Path.Combine(installDir, "WebProfile");
                    string fileCache = Path.Combine(installDir, "FileCache");
                    if (Directory.Exists(webProfile))
                    {
                        for (int retry = 0; retry < 6; retry++)
                        {
                            try
                            {
                                Directory.Delete(webProfile, true);
                                break;
                            }
                            catch
                            {
                                Thread.Sleep(500);
                            }
                        }
                    }
                    if (Directory.Exists(fileCache))
                    {
                        for (int retry = 0; retry < 6; retry++)
                        {
                            try
                            {
                                Directory.Delete(fileCache, true);
                                break;
                            }
                            catch
                            {
                                Thread.Sleep(500);
                            }
                        }
                    }
                }
            }
            catch { }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool MoveFileEx(string lpExistingFileName, string lpNewFileName, int dwFlags);

        public static void CleanupStaleTempUninstallers()
        {
            try
            {
                foreach (string f in Directory.GetFiles(Path.GetTempPath(), "nb-uninst-*.exe"))
                {
                    try { File.Delete(f); } catch { }
                }
            }
            catch { }
        }

        public static void CleanupInstallFolderFromTemp(string targetDir, bool removeProfileData)
        {
            if (string.IsNullOrEmpty(targetDir)) return;
            for (int attempt = 0; attempt < 20; attempt++)
            {
                try
                {
                    string uninstallExe = Path.Combine(targetDir, "Uninstall.exe");
                    if (File.Exists(uninstallExe)) File.Delete(uninstallExe);
                    if (Directory.Exists(targetDir))
                    {
                        if (removeProfileData || Directory.GetFileSystemEntries(targetDir).Length == 0)
                        {
                            Directory.Delete(targetDir, removeProfileData);
                        }
                    }
                    break;
                }
                catch
                {
                    Thread.Sleep(200);
                }
            }
            ScheduleSelfCleanup(removeProfileData);
        }

        public static void ScheduleSelfCleanup(bool removeProfileData)
        {
            const int MOVEFILE_DELAY_UNTIL_REBOOT = 0x04;
            try
            {
                string installDir = GetDefaultInstallDir();
                string installDirWithSep = installDir.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal)
                    ? installDir
                    : (installDir + Path.DirectorySeparatorChar);
                string uninstallExePath = Path.Combine(installDir, "Uninstall.exe");
                string selfExe = Assembly.GetExecutingAssembly().Location ?? "";
                bool runningFromInstallDir = !string.IsNullOrEmpty(selfExe)
                    && selfExe.StartsWith(installDirWithSep, StringComparison.OrdinalIgnoreCase);

                if (runningFromInstallDir && File.Exists(selfExe))
                {
                    try
                    {
                        string tempHelper = Path.Combine(
                            Path.GetTempPath(),
                            "nb-uninst-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe"
                        );
                        File.Copy(selfExe, tempHelper, true);
                        string extraFlag = removeProfileData ? " --remove-data" : "";
                        using (var p = Process.Start(new ProcessStartInfo
                        {
                            FileName = tempHelper,
                            Arguments = "--uninstall-cleanup \"" + installDir + "\"" + extraFlag,
                            UseShellExecute = false,
                            CreateNoWindow = true,
                        }))
                        { }
                        return;
                    }
                    catch { }
                }

                if (runningFromInstallDir || Directory.Exists(installDir))
                {
                    string targetUninstall = runningFromInstallDir ? selfExe : uninstallExePath;
                    if (File.Exists(targetUninstall))
                    {
                        MoveFileEx(targetUninstall, null, MOVEFILE_DELAY_UNTIL_REBOOT);
                    }
                    if (removeProfileData && Directory.Exists(installDir))
                    {
                        MoveFileEx(installDir, null, MOVEFILE_DELAY_UNTIL_REBOOT);
                    }
                }
            }
            catch { }
        }

        private static void ExtractResource(string resourceName, string targetPath)
        {
            var asm = Assembly.GetExecutingAssembly();
            using (Stream src = asm.GetManifestResourceStream(resourceName))
            {
                if (src == null)
                {
                    throw new InvalidOperationException("Missing embedded installer payload: " + resourceName);
                }
                using (FileStream dst = File.Create(targetPath))
                {
                    src.CopyTo(dst);
                }
            }
        }

        private static void CreateShortcut(
            string shortcutPath,
            string targetPath,
            string workingDir,
            string iconPath,
            string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null)
            {
                return;
            }
            object shell = null;
            object shortcut = null;
            try
            {
                shell = Activator.CreateInstance(shellType);
                shortcut = shellType.InvokeMember(
                    "CreateShortcut",
                    BindingFlags.InvokeMethod,
                    null,
                    shell,
                    new object[] { shortcutPath }
                );
                if (shortcut != null)
                {
                    Type scType = shortcut.GetType();
                    scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                    scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
                    scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconPath + ",0" });
                    scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                    scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
                }
            }
            catch
            {
                // Gracefully skip shortcut creation if Windows Script Host is disabled by policy
            }
            finally
            {
                if (shortcut != null)
                {
                    try { Marshal.FinalReleaseComObject(shortcut); } catch { }
                }
                if (shell != null)
                {
                    try { Marshal.FinalReleaseComObject(shell); } catch { }
                }
            }
        }

        private static void RegisterUninstallEntry(
            string installDir,
            string iconPath,
            string uninstallExePath,
            string appExePath)
        {
            long bytes = 0;
            try
            {
                if (File.Exists(appExePath)) bytes += new FileInfo(appExePath).Length;
                if (File.Exists(uninstallExePath)) bytes += new FileInfo(uninstallExePath).Length;
            }
            catch { }

            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + SetupMeta.UninstallKeyName))
            {
                if (key == null) return;
                key.SetValue("DisplayName", SetupMeta.AppTitle, RegistryValueKind.String);
                key.SetValue("DisplayVersion", SetupMeta.Version, RegistryValueKind.String);
                key.SetValue("Publisher", "NoteBase", RegistryValueKind.String);
                key.SetValue("DisplayIcon", iconPath, RegistryValueKind.String);
                key.SetValue("InstallLocation", installDir, RegistryValueKind.String);
                key.SetValue("UninstallString", "\"" + uninstallExePath + "\" --uninstall", RegistryValueKind.String);
                key.SetValue("QuietUninstallString", "\"" + uninstallExePath + "\" --uninstall --silent", RegistryValueKind.String);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("EstimatedSize", (int)Math.Max(64, bytes / 1024), RegistryValueKind.DWord);
            }
        }
    }

    internal sealed class SetupForm : Form
    {
        private readonly CheckBox chkDesktop;
        private readonly CheckBox chkStartMenu;
        private readonly CheckBox chkLaunch;
        private readonly Button btnInstall;
        private readonly Label lblStatus;

        public SetupForm()
        {
            Text = "Install " + SetupMeta.AppTitle;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = true;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(460, 345);
            BackColor = Color.FromArgb(248, 250, 252);
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
            }
            catch { }

            var headerPanel = new Panel
            {
                Dock = DockStyle.Top,
                Height = 96,
                BackColor = Color.FromArgb(15, 23, 42)
            };

            var iconBox = new PictureBox
            {
                Size = new Size(52, 52),
                Location = new Point(22, 22),
                SizeMode = PictureBoxSizeMode.Zoom
            };
            try
            {
                using (Stream iconStream = Assembly.GetExecutingAssembly().GetManifestResourceStream(SetupMeta.ResourceIcon))
                {
                    if (iconStream != null)
                    {
                        using (var ico = new Icon(iconStream, new Size(64, 64)))
                        {
                            iconBox.Image = ico.ToBitmap();
                        }
                    }
                }
            }
            catch { }

            var lblTitle = new Label
            {
                Text = SetupMeta.AppTitle + " Setup",
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 14.5f, FontStyle.Bold),
                AutoSize = true,
                Location = new Point(88, 20)
            };

            var lblSub = new Label
            {
                Text = SetupMeta.Subtitle + "  •  v" + SetupMeta.Version,
                ForeColor = Color.FromArgb(148, 163, 184),
                Font = new Font("Segoe UI", 8.5f, FontStyle.Regular),
                AutoSize = true,
                Location = new Point(90, 50)
            };

            headerPanel.Controls.Add(iconBox);
            headerPanel.Controls.Add(lblTitle);
            headerPanel.Controls.Add(lblSub);

            var lblFolderTitle = new Label
            {
                Text = "Install Location (Per-User, no admin password required):",
                ForeColor = Color.FromArgb(51, 65, 85),
                Font = new Font("Segoe UI", 8.5f, FontStyle.Bold),
                AutoSize = true,
                Location = new Point(24, 114)
            };

            var txtPath = new TextBox
            {
                Text = InstallerCore.GetDefaultInstallDir(),
                ReadOnly = true,
                BackColor = Color.White,
                ForeColor = Color.FromArgb(30, 41, 59),
                BorderStyle = BorderStyle.FixedSingle,
                Location = new Point(24, 136),
                Size = new Size(412, 26)
            };

            chkDesktop = new CheckBox
            {
                Text = "Create Desktop Shortcut (" + SetupMeta.AppTitle + ")",
                Checked = true,
                AutoSize = true,
                Location = new Point(26, 178)
            };

            chkStartMenu = new CheckBox
            {
                Text = "Add to Windows Start Menu",
                Checked = true,
                AutoSize = true,
                Location = new Point(26, 206)
            };

            chkLaunch = new CheckBox
            {
                Text = "Launch " + SetupMeta.AppTitle + " immediately after install",
                Checked = true,
                AutoSize = true,
                Location = new Point(26, 234)
            };

            lblStatus = new Label
            {
                Text = "Portal URL: " + SetupMeta.PortalUrl,
                ForeColor = Color.FromArgb(100, 116, 139),
                Font = new Font("Segoe UI", 8f, FontStyle.Regular),
                AutoSize = false,
                Size = new Size(412, 20),
                Location = new Point(24, 268)
            };

            var btnCancel = new Button
            {
                Text = "Cancel",
                Size = new Size(92, 34),
                Location = new Point(222, 296),
                FlatStyle = FlatStyle.System
            };
            btnCancel.Click += (s, e) => Close();

            btnInstall = new Button
            {
                Text = "Install Now",
                Size = new Size(116, 34),
                Location = new Point(320, 296),
                BackColor = Color.FromArgb(59, 73, 223),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnInstall.FlatAppearance.BorderSize = 0;
            btnInstall.Click += OnInstallClick;

            Controls.Add(headerPanel);
            Controls.Add(lblFolderTitle);
            Controls.Add(txtPath);
            Controls.Add(chkDesktop);
            Controls.Add(chkStartMenu);
            Controls.Add(chkLaunch);
            Controls.Add(lblStatus);
            Controls.Add(btnCancel);
            Controls.Add(btnInstall);
            AcceptButton = btnInstall;
            CancelButton = btnCancel;
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            btnInstall.Enabled = false;
            lblStatus.Text = "Installing " + SetupMeta.AppTitle + "...";
            Application.DoEvents();

            try
            {
                string installedExe = InstallerCore.Install(chkDesktop.Checked, chkStartMenu.Checked);
                lblStatus.Text = "Installed successfully!";

                if (chkLaunch.Checked)
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = installedExe,
                        WorkingDirectory = Path.GetDirectoryName(installedExe) ?? Environment.CurrentDirectory,
                        UseShellExecute = true
                    });
                }
                else
                {
                    MessageBox.Show(
                        SetupMeta.AppTitle + " has been installed successfully!\n\nYou can launch it anytime from your Desktop or Start Menu.",
                        SetupMeta.AppTitle + " Setup",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                }
                Close();
            }
            catch (Exception ex)
            {
                btnInstall.Enabled = true;
                lblStatus.Text = "Installation failed.";
                MessageBox.Show(
                    "Installation failed:\n\n" + ex.Message,
                    SetupMeta.AppTitle + " Setup",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }
    }

    internal static class Program
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetDefaultDllDirectories(uint DirectoryFlags);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool SetDllDirectory(string lpPathName);

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                // Mitigate DLL planting by restricting unmanaged DLL lookup to System32
                SetDefaultDllDirectories(0x00000800);
                SetDllDirectory("");
            }
            catch { }

            bool isSilent = false;
            bool isUninstall = false;
            bool isVerify = false;
            bool noLaunch = false;
            string uninstallCleanupDir = null;
            bool removeDataCleanup = false;

            for (int i = 0; i < args.Length; i++)
            {
                string rawArg = args[i] ?? "";
                string a = rawArg.Trim().ToLowerInvariant();
                if (a == "/s" || a == "--silent" || a == "-s") isSilent = true;
                else if (a == "--uninstall" || a == "/uninstall") isUninstall = true;
                else if (a == "--verify" || a == "/verify") isVerify = true;
                else if (a == "--no-launch") noLaunch = true;
                else if (a == "--remove-data") removeDataCleanup = true;
                else if (a == "--uninstall-cleanup" && i + 1 < args.Length)
                {
                    uninstallCleanupDir = args[++i];
                }
            }

            if (!string.IsNullOrEmpty(uninstallCleanupDir))
            {
                InstallerCore.CleanupInstallFolderFromTemp(uninstallCleanupDir, removeDataCleanup);
                return 0;
            }

            InstallerCore.CleanupStaleTempUninstallers();

            if (isVerify)
            {
                string err;
                if (!InstallerCore.VerifyEmbeddedResources(out err))
                {
                    Console.Error.WriteLine(err);
                    return 2;
                }
                return 0;
            }

            if (isUninstall)
            {
                bool removeUserData = false;
                if (!isSilent)
                {
                    DialogResult res = MessageBox.Show(
                        "Are you sure you want to uninstall " + SetupMeta.AppTitle + " from your PC?",
                        "Uninstall " + SetupMeta.AppTitle,
                        MessageBoxButtons.YesNo,
                        MessageBoxIcon.Question
                    );
                    if (res != DialogResult.Yes) return 0;

                    DialogResult dataRes = MessageBox.Show(
                        "Do you want to KEEP your offline cached files and PDF highlights/brush annotations on this PC?\n\nClick YES to keep your offline notes & highlights.\nClick NO to permanently delete all cached offline files and annotations.",
                        "Offline Notes & Annotations",
                        MessageBoxButtons.YesNoCancel,
                        MessageBoxIcon.Question
                    );
                    if (dataRes == DialogResult.Cancel) return 0;
                    removeUserData = (dataRes == DialogResult.No);
                }
                InstallerCore.Uninstall(removeUserData);
                if (!isSilent)
                {
                    MessageBox.Show(
                        SetupMeta.AppTitle + " has been uninstalled cleanly." +
                        (removeUserData ? "" : "\n\nYour offline cached files and PDF annotations were preserved."),
                        "Uninstall Complete",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                }
                InstallerCore.ScheduleSelfCleanup(removeUserData);
                return 0;
            }

            if (isSilent)
            {
                string installed = InstallerCore.Install(true, true);
                if (!noLaunch)
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = installed,
                        WorkingDirectory = Path.GetDirectoryName(installed) ?? Environment.CurrentDirectory,
                        UseShellExecute = true
                    });
                }
                return 0;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
            return 0;
        }
    }
}
