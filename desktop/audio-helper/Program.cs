using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;

namespace AudioHelper
{
    // Usage:
    //   audio-helper list                  -> JSON array of processes with audio sessions
    //   audio-helper owner <hwnd> [...]    -> JSON object { "<hwnd>": { pid, exe } }
    //   audio-helper capture <pid>         -> raw f32le 48 kHz stereo PCM on stdout until stdin closes
    internal static class Program
    {
        private const int SampleRate = 48000;
        private const int Channels = 2;
        private const int BytesPerFrame = Channels * 4;

        private static int Main(string[] args)
        {
            try
            {
                if (args.Length >= 1 && args[0] == "list") return List();
                if (args.Length >= 2 && args[0] == "owner") return Owner(args);
                if (args.Length == 2 && args[0] == "capture" && uint.TryParse(args[1], out uint pid)) return Capture(pid);
            }
            catch (Exception e)
            {
                Console.Error.WriteLine("error: " + e.Message);
                return 1;
            }
            Console.Error.WriteLine("usage: audio-helper list | owner <hwnd>... | capture <pid>");
            return 2;
        }

        // ---------- helpers ----------
        private static string ImagePath(uint pid)
        {
            IntPtr h = Native.OpenProcess(0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid);
            if (h == IntPtr.Zero) return null;
            try
            {
                char[] buf = new char[1024];
                uint size = (uint)buf.Length;
                return Native.QueryFullProcessImageNameW(h, 0, buf, ref size) ? new string(buf, 0, (int)size) : null;
            }
            finally { Native.CloseHandle(h); }
        }

        // ---------- list ----------
        private static int List()
        {
            var seen = new Dictionary<uint, bool>(); // pid -> active
            var enumType = Type.GetTypeFromCLSID(Native.CLSID_MMDeviceEnumerator);
            var enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(enumType);
            Check(enumerator.GetDefaultAudioEndpoint(0 /* render */, 0 /* console */, out IMMDevice device), "GetDefaultAudioEndpoint");
            Guid iid = Native.IID_IAudioSessionManager2;
            Check(device.Activate(ref iid, 23 /* CLSCTX_ALL */, IntPtr.Zero, out IntPtr mgrPtr), "Activate session manager");
            var mgr = (IAudioSessionManager2)Marshal.GetObjectForIUnknown(mgrPtr);
            Check(mgr.GetSessionEnumerator(out IAudioSessionEnumerator sessions), "GetSessionEnumerator");
            Check(sessions.GetCount(out int count), "GetCount");
            uint self = (uint)Environment.ProcessId;
            for (int i = 0; i < count; i++)
            {
                if (sessions.GetSession(i, out IAudioSessionControl2 s) != 0 || s == null) continue;
                if (s.GetProcessId(out uint pid) != 0 || pid == 0 || pid == self) continue;
                if (s.GetState(out int state) != 0 || state == 2 /* expired */) continue;
                bool active = state == 1;
                if (!seen.TryGetValue(pid, out bool prev) || (active && !prev)) seen[pid] = active;
            }

            using var stdout = Console.OpenStandardOutput();
            using var w = new Utf8JsonWriter(stdout);
            w.WriteStartArray();
            foreach (var kv in seen)
            {
                string name = null, title = null;
                try
                {
                    using var p = Process.GetProcessById((int)kv.Key);
                    name = p.ProcessName;
                    title = p.MainWindowTitle;
                }
                catch { /* process gone or access denied */ }
                if (name == null) continue; // exited since enumeration
                w.WriteStartObject();
                w.WriteNumber("pid", kv.Key);
                w.WriteString("name", name);
                w.WriteString("title", string.IsNullOrEmpty(title) ? null : title);
                w.WriteString("exe", ImagePath(kv.Key));
                w.WriteBoolean("active", kv.Value);
                w.WriteEndObject();
            }
            w.WriteEndArray();
            w.Flush();
            return 0;
        }

        private static void Check(int hr, string what)
        {
            if (hr != 0) throw new InvalidOperationException(what + " failed (0x" + hr.ToString("X8") + ")");
        }

        // ---------- owner ----------
        private static int Owner(string[] args)
        {
            using var stdout = Console.OpenStandardOutput();
            using var w = new Utf8JsonWriter(stdout);
            w.WriteStartObject();
            for (int i = 1; i < args.Length; i++)
            {
                if (!long.TryParse(args[i], out long hwnd)) continue;
                Native.GetWindowThreadProcessId(new IntPtr(hwnd), out uint pid);
                if (pid == 0) continue;
                w.WriteStartObject(args[i]);
                w.WriteNumber("pid", pid);
                w.WriteString("exe", ImagePath(pid));
                w.WriteEndObject();
            }
            w.WriteEndObject();
            w.Flush();
            return 0;
        }

        // ---------- capture ----------
        private sealed class Handler : IActivateAudioInterfaceCompletionHandler, IAgileObject
        {
            public readonly ManualResetEvent Done = new ManualResetEvent(false);
            public int Hr;
            public object Iface;
            public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation op)
            {
                try
                {
                    int hr = op.GetActivateResult(out int result, out object iface);
                    Hr = hr != 0 ? hr : result;
                    Iface = iface;
                }
                catch (Exception e) { Hr = e.HResult != 0 ? e.HResult : -1; }
                Done.Set();
                return 0;
            }
        }

        private static int Capture(uint pid)
        {
            // AUDIOCLIENT_ACTIVATION_PARAMS { type=PROCESS_LOOPBACK(1), pid, mode=INCLUDE_TARGET_PROCESS_TREE(0) }
            IntPtr prm = Marshal.AllocHGlobal(12);
            Marshal.WriteInt32(prm, 0, 1);
            Marshal.WriteInt32(prm, 4, (int)pid);
            Marshal.WriteInt32(prm, 8, 0);
            // PROPVARIANT (x64): vt=VT_BLOB(0x41), blob { cbSize, pBlobData } at offset 8 / 16
            IntPtr pv = Marshal.AllocHGlobal(24);
            for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
            Marshal.WriteInt16(pv, 0, 0x41);
            Marshal.WriteInt32(pv, 8, 12);
            Marshal.WriteIntPtr(pv, 16, prm);

            // WAVEFORMATEX: IEEE float, 2ch, 48000, 32-bit
            IntPtr fmt = Marshal.AllocHGlobal(18);
            Marshal.WriteInt16(fmt, 0, 3);
            Marshal.WriteInt16(fmt, 2, Channels);
            Marshal.WriteInt32(fmt, 4, SampleRate);
            Marshal.WriteInt32(fmt, 8, SampleRate * BytesPerFrame);
            Marshal.WriteInt16(fmt, 12, BytesPerFrame);
            Marshal.WriteInt16(fmt, 14, 32);
            Marshal.WriteInt16(fmt, 16, 0);

            var handler = new Handler();
            Guid iid = Native.IID_IAudioClient;
            Check(Native.ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iid, pv, handler, out var op),
                "ActivateAudioInterfaceAsync");
            if (!handler.Done.WaitOne(10000)) throw new TimeoutException("process loopback activation timed out");
            GC.KeepAlive(op);
            Check(handler.Hr, "process loopback activation (is the PID valid / Windows 10 2004+?)");
            var client = (IAudioClient)handler.Iface;

            const uint LOOPBACK = 0x00020000, EVENTCALLBACK = 0x00040000;
            Check(client.Initialize(0 /* shared */, LOOPBACK | EVENTCALLBACK, 200000, 0, fmt, IntPtr.Zero), "IAudioClient.Initialize");
            IntPtr evt = Native.CreateEventW(IntPtr.Zero, false, false, IntPtr.Zero);
            Check(client.SetEventHandle(evt), "SetEventHandle");
            Guid cid = Native.IID_IAudioCaptureClient;
            Check(client.GetService(ref cid, out object capObj), "GetService(IAudioCaptureClient)");
            var cap = (IAudioCaptureClient)capObj;

            // Stop when stdin closes (parent exited / asked us to stop).
            int stop = 0;
            var watcher = new Thread(() =>
            {
                try
                {
                    var stdin = Console.OpenStandardInput();
                    var b = new byte[256];
                    while (stdin.Read(b, 0, b.Length) > 0) { }
                }
                catch { }
                Volatile.Write(ref stop, 1);
            }) { IsBackground = true };
            watcher.Start();

            using var stdout = Console.OpenStandardOutput();
            Check(client.Start(), "IAudioClient.Start");
            var clock = Stopwatch.StartNew();
            long emitted = 0; // frames written
            byte[] scratch = new byte[0];
            byte[] zeros = new byte[SampleRate / 10 * BytesPerFrame];

            try
            {
                while (Volatile.Read(ref stop) == 0)
                {
                    Native.WaitForSingleObject(evt, 20);
                    bool dead = false;
                    while (true)
                    {
                        if (cap.GetNextPacketSize(out uint next) != 0) { dead = true; break; }
                        if (next == 0) break;
                        int hr = cap.GetBuffer(out IntPtr data, out uint frames, out uint flags, out _, out _);
                        if (hr != 0) { if (hr != unchecked((int)0x88890007)) dead = true; break; }
                        int bytes = (int)frames * BytesPerFrame;
                        if (scratch.Length < bytes) scratch = new byte[bytes];
                        if ((flags & 0x2 /* SILENT */) != 0) Array.Clear(scratch, 0, bytes);
                        else Marshal.Copy(data, scratch, 0, bytes);
                        cap.ReleaseBuffer(frames);
                        stdout.Write(scratch, 0, bytes);
                        emitted += frames;
                    }
                    // When the process is silent the engine may deliver nothing at all:
                    // pad with zeros so the output keeps real-time pace.
                    long expected = clock.ElapsedMilliseconds * SampleRate / 1000;
                    long deficit = expected - emitted;
                    if (deficit > SampleRate / 10)
                    {
                        long pad = deficit - SampleRate / 50; // leave ~20 ms of slack for late real data
                        while (pad > 0)
                        {
                            int n = (int)Math.Min(pad, zeros.Length / BytesPerFrame);
                            stdout.Write(zeros, 0, n * BytesPerFrame);
                            emitted += n;
                            pad -= n;
                        }
                    }
                    stdout.Flush();
                    if (dead) break;
                }
            }
            catch (IOException) { /* parent closed our stdout */ }
            finally
            {
                client.Stop();
                Native.CloseHandle(evt);
            }
            return 0;
        }
    }
}
