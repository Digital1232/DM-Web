using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Threading;
using Microsoft.Win32;

public static class OneDeskTrayWindows
{
    private static long lockedAt;

    public static long LockedAt { get { return Interlocked.Read(ref lockedAt); } }

    public static void WatchSession() { SystemEvents.SessionSwitch += OnSessionSwitch; }
    public static void StopWatching() { SystemEvents.SessionSwitch -= OnSessionSwitch; }

    private static void OnSessionSwitch(object sender, SessionSwitchEventArgs args)
    {
        if (args.Reason == SessionSwitchReason.SessionLock)
            Interlocked.Exchange(ref lockedAt, DateTime.UtcNow.Ticks);
        else if (args.Reason == SessionSwitchReason.SessionUnlock ||
                 args.Reason == SessionSwitchReason.SessionLogoff)
            Interlocked.Exchange(ref lockedAt, 0);
    }

    public static void SetToastIdentity(string shortcut, string appId)
    {
        var clsid = new Guid("00021401-0000-0000-C000-000000000046");
        object link = Activator.CreateInstance(Type.GetTypeFromCLSID(clsid));
        try
        {
            var file = (IPersistFile)link;
            file.Load(shortcut, 2);
            var properties = (IPropertyStore)link;
            var key = new PropertyKey {
                Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),
                Id = 5
            };
            SetValue(properties, key, 31, Marshal.StringToCoTaskMemUni(appId));
            // The stub allows notification persistence. The toast uses HTTPS activation.
            key.Id = 26;
            var activator = new Guid("907562E4-B33F-4E7A-AF88-7AE260E6C651");
            IntPtr buffer = Marshal.AllocCoTaskMem(Marshal.SizeOf(typeof(Guid)));
            Marshal.StructureToPtr(activator, buffer, false);
            SetValue(properties, key, 72, buffer);
            properties.Commit();
            file.Save(shortcut, true);
        }
        finally { Marshal.ReleaseComObject(link); }
    }

    private static void SetValue(IPropertyStore store, PropertyKey key, ushort type, IntPtr data)
    {
        try
        {
            var value = new PropVariant { Type = type, Data = data };
            store.SetValue(ref key, ref value);
        }
        finally { Marshal.FreeCoTaskMem(data); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey { public Guid Format; public uint Id; }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropVariant
    {
        public ushort Type;
        private ushort reserved1, reserved2, reserved3;
        public IntPtr Data;
        private IntPtr padding;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropVariant value);
        void SetValue(ref PropertyKey key, ref PropVariant value);
        void Commit();
    }
}
