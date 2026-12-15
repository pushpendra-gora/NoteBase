using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace NoteBaseDesktop
{
    internal static class PortalConfig
    {
#if PORTAL_COORDINATOR
        public const string PortalKey = "Coordinator";
        public const string AppTitle = "NoteBase Coordinator";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/coordinator";
        public const string WindowClass = "NoteBaseCoordinatorApp";
#elif PORTAL_ADMIN
        public const string PortalKey = "Admin";
        public const string AppTitle = "NoteBase Admin";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/admin";
        public const string WindowClass = "NoteBaseAdminApp";
#else
        public const string PortalKey = "Student";
        public const string AppTitle = "NoteBase";
        public const string PortalUrl = "https://notebase-sigma.vercel.app/";
        public const string WindowClass = "NoteBaseStudentApp";
#endif
    }

    internal static class Program
    {
        [STAThread]
        private static int Main()
        {
            try
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string profileDir = Path.Combine(localAppData, "NoteBase", PortalConfig.PortalKey, "WebProfile");
                Directory.CreateDirectory(profileDir);

                bool isEdge;
                string browserPath = FindChromiumBrowser(out isEdge);
                if (!string.IsNullOrEmpty(browserPath))
                {
                    string extraEdgeFlags = isEdge ? " --disable-features=msEdgeSidebarV2" : "";
                    string args = string.Format(
                        "--app=\"{0}\" --user-data-dir=\"{1}\" --class=\"{2}\" --window-size=1280,840 --no-first-run --no-default-browser-check{3}",
                        PortalConfig.PortalUrl,
                        profileDir,
                        PortalConfig.WindowClass,
                        extraEdgeFlags
                    );

                    var psi = new ProcessStartInfo
                    {
                        FileName = browserPath,
                        Arguments = args,
                        UseShellExecute = false,
                        WorkingDirectory = Path.GetDirectoryName(browserPath) ?? Environment.CurrentDirectory
                    };
                    Process.Start(psi);
                    return 0;
                }

                // Fallback: open in system default HTTPS handler if Edge/Chrome/Brave are unavailable
                Process.Start(new ProcessStartInfo(PortalConfig.PortalUrl) { UseShellExecute = true });
                return 0;
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Unable to launch " + PortalConfig.AppTitle + ".\n\n" + ex.Message,
                    PortalConfig.AppTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }
        }

        private static string FindChromiumBrowser(out bool isEdge)
        {
            isEdge = false;
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] edgeCandidates =
            {
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(local, "Microsoft", "Edge", "Application", "msedge.exe"),
            };
            foreach (string path in edgeCandidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                {
                    isEdge = true;
                    return path;
                }
            }

            string[] chromiumCandidates =
            {
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                Path.Combine(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                Path.Combine(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
            };
            foreach (string path in chromiumCandidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                {
                    return path;
                }
            }

            return null;
        }
    }
}
