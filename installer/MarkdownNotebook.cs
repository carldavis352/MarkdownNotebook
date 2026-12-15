// MarkdownNotebook.exe: Markdown Notebook in the Windows notification area.
//
// Starts the server (node app\server\dist\server.js) with no window, opens the app in the browser
// once it answers, and stops the server when you quit. The server watches a pipe held by this
// program, so it stops too if this program is ended some other way.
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

    static string Address()
    {
        int port;
        object set;
        if (!int.TryParse(Environment.GetEnvironmentVariable("MARKDOWN_NOTEBOOK_PORT"), out port) || port < 1)
            port = Settings().TryGetValue("port", out set) && set is int ? (int)set : 8870;
        return "http://127.0.0.1:" + port;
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

    void StartServer()
    {
        if (server != null || quitting) return;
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
        if (log != null) lock (logLock) log.Dispose();
    }
}
