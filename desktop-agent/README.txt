One Desk - App Usage Tracker (Windows)
======================================

Records which apps and websites you use, and for how long, ONLY while you are
checked in on One Desk (not on a break). Results show in One Desk > App Usage.

INSTALL
  1. Extract this zip (right-click > Extract All).
  2. Double-click install.cmd.
     If Windows says "Windows protected your PC": More info > Run anyway.
  3. Type Y, then sign in with your One Desk email and password.
  No admin rights needed. It starts automatically with Windows.

WHAT IS RECORDED
  - The name of the app in front (Photoshop, After Effects, Chrome ...)
  - For browsers, the site name when known (YouTube, Instagram, Canva ...)
  - Minutes per app, and Idle time (no mouse/keyboard for 2+ minutes)
  - Storage summary: total/used space of all drives (C: size ONLY - no C: folders)
  - On non-C: drives (D:, E:, ...): folder names, file count, size, and dominant file type
    synced to One Desk > File Manager every 6 hours (or when an admin requests a rescan)

NEVER RECORDED
  Window titles, page addresses, keystrokes, screenshots, file contents, C: folders, messages.

DESKTOP WIDGET AND LOCK-SCREEN REMINDERS
  The floating One Desk card opens at sign-in. Drag the title to move it.
  Options includes Always on top, Light theme, and Compact size.
  The card remembers its position and options. Start break and Resume update
  your One Desk attendance directly. The relevant button becomes available
  when the card receives your current check-in or break state.
  Use Hide to dismiss the card and open One Desk from Start to restore it.
  Look for One Desk in the Windows notification area, including hidden icons.
  Double-click it to restore the desktop widget.
  The tray asks Windows to show one reminder after five minutes of being locked.
  Select Open One Desk, unlock Windows, and use the dashboard's attendance controls.
  The reminder contains no employee, task, or attendance details.
  Right-click the tray icon to turn reminders off or send a test reminder.
  Lock-screen delivery depends on Windows notification settings and device policy.
  In Settings > System > Notifications, allow notifications from One Desk and
  enable notifications on the lock screen. To test delivery, press Win+L and
  leave the PC awake for five minutes.
  Exit tray closes the shortcut and reminders until the next sign-in or until
  you open One Desk from the Start menu. The usage tracker continues separately.

REMOVE
  Run %LOCALAPPDATA%\OneDeskTracker\uninstall.cmd

TROUBLESHOOTING
  Log file: %LOCALAPPDATA%\OneDeskTracker\agent.log
  Changed your One Desk password? Run install.cmd again.
