// MarkdownNotebook.exe: Markdown Notebook in the Windows notification area.
//
// Starts the server (node app\server\dist\server.js) with no window, opens the app in the browser
// once it answers, and stops the server when you quit. The server watches a pipe held by this
// program, so it stops too if this program is ended some other way.
//
// When Markdown Notebook is installed as a Windows service (an installer option), the service runs
// the server instead: this program then starts none, and shows whether the service is running.
// Only a service that is this person's own counts: it runs as them, and runs this install's files
// (another person on the same computer may have installed one).
//
//   MarkdownNotebook.exe                start, or if already running just open the browser
//   MarkdownNotebook.exe --background   start without opening the browser (start at sign-in)
//   MarkdownNotebook.exe --quit         ask a running one to quit, and wait for it (the installer uses it)
//
// Compiled by scripts/build-installer.ts with the C# compiler that is part of Windows (C# 5).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.ServiceProcess;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("Markdown Notebook")]
[assembly: AssemblyProduct("Markdown Notebook")]

static class Program
{
    const string RunningName = @"Local\MarkdownNotebook.Running";
    const string OpenName = @"Local\MarkdownNotebook.Open";
    const string QuitName = @"Local\MarkdownNotebook.Quit";

    [STAThread]
    static int Main(string[] args)
    {
        bool quit = Array.IndexOf(args, "--quit") >= 0;
        bool background = Array.IndexOf(args, "--background") >= 0;
        using (var open = new EventWaitHandle(false, EventResetMode.AutoReset, OpenName))
        using (var stop = new EventWaitHandle(false, EventResetMode.AutoReset, QuitName))
        using (var running = new Mutex(false, RunningName))
        {
            if (!TryTake(running, 0))
            {
                if (!quit)
                {
                    if (!background) open.Set();
                    return 0;
                }
                stop.Set();
                bool gone = TryTake(running, 15000);
                if (gone) running.ReleaseMutex();
                return gone ? 0 : 1;
            }
            try
            {
                if (quit) return 0;
                Application.EnableVisualStyles();
                using (var tray = new Tray(open, stop, !background))
                {
                    if (tray.Start()) Application.Run();
                }
                return 0;
            }
            finally
            {
                running.ReleaseMutex();
            }
        }
    }

    static bool TryTake(Mutex mutex, int ms)
    {
        try { return mutex.WaitOne(ms); }
        catch (AbandonedMutexException) { return true; }
    }
}

sealed class Tray : IDisposable
{
    const string Name = "Markdown Notebook";
    /// <summary>The Windows service's name (server/src/service.ts).</summary>
    const string ServiceId = "MarkdownNotebook";
    static readonly string settingsDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Name);
    readonly string home = AppDomain.CurrentDomain.BaseDirectory;
    readonly string logPath = Path.Combine(settingsDir, "server.log");
    readonly EventWaitHandle open, stop;
    readonly object logLock = new object();
    readonly NotifyIcon icon = new NotifyIcon();
    readonly Control ui = new Control();
    ToolStripMenuItem startStop;
    bool openWhenReady;
    bool quitting;
    bool stopping;
    volatile bool ready;
    Process server;
    StreamWriter log;
    bool serviceMode;
    System.Windows.Forms.Timer serviceTimer;

    public Tray(EventWaitHandle open, EventWaitHandle stop, bool openWhenReady)
    {
        this.open = open;
        this.stop = stop;
        this.openWhenReady = openWhenReady;
        var handle = ui.Handle; // made here, so other threads can hand work to this one
    }

    /// <summary>The settings file the server reads, or nothing when it isn't there or can't be read.</summary>
    static Dictionary<string, object> Settings()
    {
        try
        {
            string path = Environment.GetEnvironmentVariable("MARKDOWN_NOTEBOOK_CONFIG");
            if (string.IsNullOrEmpty(path)) path = Path.Combine(settingsDir, "config.json");
            return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(path)) ?? new Dictionary<string, object>();
        }
        catch { return new Dictionary<string, object>(); }
    }

    /// <summary>Where the server answers on this computer: an address it listens on ("bind" in the settings), this computer's own first.</summary>
    internal static string Address()
    {
        int port;
        object set;
        var settings = Settings();
        if (!int.TryParse(Environment.GetEnvironmentVariable("MARKDOWN_NOTEBOOK_PORT"), out port) || port < 1)
            port = settings.TryGetValue("port", out set) && set is int ? (int)set : 8870;
        return "http://" + Host(settings) + ":" + port;
    }

    /// <summary>
    /// The first loopback address in "bind" (127.x, ::1 or localhost); else 127.0.0.1 for one that
    /// means every address (0.0.0.0, ::); else the first one, such as a Tailscale address. Only IP
    /// addresses and localhost are taken from it; with none of those, 127.0.0.1.
    /// </summary>
    static string Host(Dictionary<string, object> settings)
    {
        object set;
        var bind = new List<string>();
        if (!settings.TryGetValue("bind", out set) || set == null) set = "127.0.0.1";
        if (set is string) bind.Add((string)set);
        else if (set is System.Collections.IEnumerable)
            foreach (object b in (System.Collections.IEnumerable)set)
                if (b is string) bind.Add((string)b);
        string first = null;
        bool every = false;
        foreach (string given in bind)
        {
            string a = given.Trim().TrimStart('[').TrimEnd(']').ToLowerInvariant();
            if (a == "localhost") return a;
            IPAddress ip;
            string host = UrlHost(a, out ip);
            if (host == null) continue;
            if (IPAddress.IsLoopback(ip)) return host;
            if (ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any)) every = true;
            if (first == null) first = host;
        }
        return every || first == null ? "127.0.0.1" : first;
    }

    /// <summary>An IP address as the host of a URL (IPv6 in brackets, a zone id's % encoded), or null for anything else.</summary>
    internal static string UrlHost(string text, out IPAddress ip)
    {
        ip = null;
        int cut = text.IndexOf('%');
        string address = cut < 0 ? text : text.Substring(0, cut);
        string zone = cut < 0 ? null : text.Substring(cut + 1);
        if (address.IndexOf(':') >= 0)
        {
            if (zone != null && !System.Text.RegularExpressions.Regex.IsMatch(zone, "^[a-z0-9._-]{1,64}\\z")) return null;
            if (!IPAddress.TryParse(address, out ip) || ip.AddressFamily != System.Net.Sockets.AddressFamily.InterNetworkV6) return null;
            return "[" + address + (zone == null ? "" : "%25" + zone) + "]";
        }
        if (zone != null || !System.Text.RegularExpressions.Regex.IsMatch(address, "^[0-9]{1,3}[.][0-9]{1,3}[.][0-9]{1,3}[.][0-9]{1,3}\\z")) return null;
        if (!IPAddress.TryParse(address, out ip)) return null;
        return address;
    }

    string Node { get { return Path.Combine(home, @"node\node.exe"); } }
    string Script { get { return Path.Combine(home, @"app\server\dist\server.js"); } }

    public bool Start()
    {
        if (!File.Exists(Node) || !File.Exists(Script))
        {
            Say("Markdown Notebook's files are missing. Install it again.");
            return false;
        }
        Directory.CreateDirectory(settingsDir);
        serviceMode = ServiceIsOurs();
        if (serviceMode) return StartForService();
        log = new StreamWriter(logPath, false) { AutoFlush = true };

        var menu = new ContextMenuStrip();
        menu.Items.Add("Open Markdown Notebook", null, delegate { OpenApp(); }).Font = new System.Drawing.Font(menu.Font, System.Drawing.FontStyle.Bold);
        menu.Items.Add("Open notes folder", null, delegate { OpenFolder(); });
        menu.Items.Add(new ToolStripSeparator());
        startStop = new ToolStripMenuItem("Stop the server", null, delegate { if (server != null) StopServer(); else StartServer(); });
        menu.Items.Add(startStop);
        menu.Items.Add("Show log", null, delegate { Run("notepad.exe", "\"" + logPath + "\""); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit", null, delegate { Quit(); });
        icon.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        icon.Text = Name;
        icon.ContextMenuStrip = menu;
        icon.MouseClick += delegate(object sender, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenApp(); };
        icon.Visible = true;

        StartServer();
        InBackground(delegate { while (open.WaitOne()) Later(OpenApp); });
        InBackground(delegate { stop.WaitOne(); Later(Quit); });
        return true;
    }

    /// <summary>Whether the Windows service is this person's, running this install (see installer/service.ps1).</summary>
    bool ServiceIsOurs()
    {
        try
        {
            using (var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + ServiceId))
            {
                if (key == null) return false;
                string account = key.GetValue("ObjectName") as string;
                string image = key.GetValue("ImagePath", "", Microsoft.Win32.RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
                string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Markdown Notebook Service");
                if (account == null || image != "\"" + Path.Combine(dir, "MarkdownNotebookService.exe") + "\"") return false;
                if (account.StartsWith(@".\")) account = Environment.MachineName + account.Substring(1);
                var sid = new System.Security.Principal.NTAccount(account).Translate(typeof(System.Security.Principal.SecurityIdentifier));
                if (!sid.Equals(System.Security.Principal.WindowsIdentity.GetCurrent().User)) return false;
                var xml = new System.Xml.XmlDocument();
                xml.Load(Path.Combine(dir, "MarkdownNotebookService.xml"));
                var node = xml.SelectSingleNode("/service/executable");
                return node != null && string.Equals(node.InnerText, Path.Combine(home, @"node\node.exe"), StringComparison.OrdinalIgnoreCase);
            }
        }
        catch (Exception) { return false; }
    }

    /// <summary>The Windows service's state, or null when it is not installed.</summary>
    static ServiceControllerStatus? ServiceStatus()
    {
        try
        {
            foreach (var service in ServiceController.GetServices())
                using (service)
                    if (string.Equals(service.ServiceName, ServiceId, StringComparison.OrdinalIgnoreCase)) return service.Status;
        }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
        return null;
    }

    /// <summary>The service runs the server: this shows its state, and opens the app when it answers.</summary>
    bool StartForService()
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add("Open Markdown Notebook", null, delegate { OpenApp(); }).Font = new System.Drawing.Font(menu.Font, System.Drawing.FontStyle.Bold);
        menu.Items.Add("Open notes folder", null, delegate { OpenFolder(); });
        menu.Items.Add(new ToolStripSeparator());
        startStop = new ToolStripMenuItem("Windows service: checking...") { Enabled = false };
        menu.Items.Add(startStop);
        menu.Items.Add("Open Services (to start or stop it)", null, delegate { Run("services.msc", null); });
        menu.Items.Add("Show log", null, delegate { Run("explorer.exe", "\"" + Path.Combine(settingsDir, "service-logs") + "\""); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit", null, delegate { Quit(); });
        icon.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        icon.Text = Name;
        icon.ContextMenuStrip = menu;
        icon.MouseClick += delegate(object sender, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenApp(); };
        icon.Visible = true;

        serviceTimer = new System.Windows.Forms.Timer { Interval = 5000 };
        serviceTimer.Tick += delegate { InBackground(CheckService); };
        serviceTimer.Start();
        InBackground(CheckService);
        InBackground(delegate { while (open.WaitOne()) Later(OpenApp); });
        InBackground(delegate { stop.WaitOne(); Later(Quit); });
        return true;
    }

    /// <summary>Whether the service is running and the app answers; shown in the menu and the icon's tip.</summary>
    void CheckService()
    {
        var status = ServiceStatus();
        bool answers = false;
        if (status == ServiceControllerStatus.Running)
        {
            try
            {
                using (var web = new WebClient { Proxy = null })
                    answers = web.DownloadString(Address() + "/api/health").Contains("\"markdown-notebook\"");
            }
            catch (WebException) { }
        }
        string state = status == null ? "not installed" : status == ServiceControllerStatus.Running ? (answers ? "running" : "starting") : status.Value.ToString().ToLowerInvariant();
        Later(delegate
        {
            if (quitting) return;
            bool was = ready;
            ready = answers;
            startStop.Text = "Windows service: " + state;
            icon.Text = answers ? Name : Name + " (service " + state + ")";
            if (answers && !was && openWhenReady)
            {
                openWhenReady = false;
                Run(Address(), null);
            }
        });
    }

    void StartServer()
    {
        if (server != null || quitting || serviceMode) return;
        var info = new ProcessStartInfo(Node, "\"" + Script + "\"")
        {
            WorkingDirectory = Path.Combine(home, "app"),
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        info.EnvironmentVariables["MARKDOWN_NOTEBOOK_PARENT"] = "stdin";
        var started = new Process { StartInfo = info, EnableRaisingEvents = true };
        started.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { Log(e.Data); };
        started.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { Log(e.Data); };
        started.Exited += delegate { Later(delegate { ServerStopped(started); }); };
        try
        {
            started.Start();
        }
        catch (Exception e)
        {
            Say("The server could not be started: " + e.Message);
            return;
        }
        started.BeginOutputReadLine();
        started.BeginErrorReadLine();
        server = started;
        ready = false;
        stopping = false;
        startStop.Text = "Stop the server";
        icon.Text = Name;
        InBackground(delegate { WaitUntilReady(started); });
    }

    void StopServer()
    {
        var running = server;
        if (running == null) return;
        stopping = true;
        ready = false;
        try
        {
            running.StandardInput.Close(); // the server stops when this pipe closes
            if (!running.WaitForExit(5000)) running.Kill();
        }
        catch (InvalidOperationException) { }
        catch (IOException) { }
        catch (System.ComponentModel.Win32Exception) { }
    }

    void WaitUntilReady(Process started)
    {
        string health = Address() + "/api/health";
        for (int i = 0; i < 150 && !quitting && !started.HasExited; i++)
        {
            try
            {
                using (var web = new WebClient { Proxy = null })
                {
                    if (web.DownloadString(health).Contains("\"markdown-notebook\""))
                    {
                        Later(delegate
                        {
                            if (server != started) return;
                            ready = true;
                            if (openWhenReady) OpenApp();
                        });
                        return;
                    }
                }
            }
            catch (WebException) { }
            Thread.Sleep(200);
        }
    }

    void ServerStopped(Process stopped)
    {
        if (server != stopped) return;
        server = null;
        ready = false;
        if (quitting) return;
        startStop.Text = "Start the server";
        icon.Text = Name + " (stopped)";
        if (!stopping)
            icon.ShowBalloonTip(10000, Name, "The server stopped. If another program uses its port, set \"port\" in config.json. \"Show log\" has the details.", ToolTipIcon.Warning);
        stopping = false;
    }

    void OpenApp()
    {
        // Asked for before the server answers: opened as soon as it does.
        if (ready) Run(Address(), null);
        else if (serviceMode)
        {
            openWhenReady = true;
            icon.ShowBalloonTip(10000, Name, "The Markdown Notebook service is not answering yet. It opens when it does; if the service is stopped, start it in Services.", ToolTipIcon.Info);
        }
        else
        {
            openWhenReady = true;
            StartServer();
        }
    }

    void OpenFolder()
    {
        object dir;
        if (Settings().TryGetValue("notesRoot", out dir) && dir is string && Directory.Exists((string)dir)) Run("explorer.exe", "\"" + dir + "\"");
        else OpenApp();
    }

    void Quit()
    {
        if (quitting) return;
        quitting = true;
        icon.Visible = false;
        if (serviceTimer != null) serviceTimer.Stop();
        StopServer();
        Application.Exit();
    }

    void Log(string line)
    {
        if (line == null) return;
        lock (logLock)
        {
            try { log.WriteLine(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + line); }
            catch (ObjectDisposedException) { }
        }
    }

    void Later(Action action)
    {
        try { ui.BeginInvoke(action); }
        catch (InvalidOperationException) { }
    }

    static void InBackground(ThreadStart work)
    {
        new Thread(work) { IsBackground = true }.Start();
    }

    static void Run(string file, string arguments)
    {
        try { Process.Start(new ProcessStartInfo(file, arguments ?? "") { UseShellExecute = true }); }
        catch (Exception e) { Say("Could not open " + file + ": " + e.Message); }
    }

    static void Say(string text)
    {
        MessageBox.Show(text, Name, MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    public void Dispose()
    {
        icon.Dispose();
        ui.Dispose();
        if (serviceTimer != null) serviceTimer.Dispose();
        if (log != null) lock (logLock) log.Dispose();
    }
}
