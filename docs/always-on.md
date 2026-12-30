# A computer that is always on

For the notebook at home: the dashboard starts by itself when you sign in to Windows, starts again if it ends, and the notebook does not go to sleep. Do this after `docs/install-windows.md`, when step 9 works.

**What was checked:** the script that keeps the dashboard running, on Linux. **Everything about Windows here was written from Microsoft's documentation or from general knowledge, and has not been run**: there is no Windows computer where this was written. So do the test at the end.

It does not have to be on all week. It has to be on, signed in and running **from half an hour before a match until the match has ended**.

## 1. Windows does not go to sleep

Leave the notebook plugged in. In **PowerShell**:

```powershell
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
```

Zero means never; it holds while the notebook is plugged in. The screen may turn off, that does no harm.

**Closing the lid** puts a notebook to sleep all the same. Leave it open, or change it: Control Panel, Power Options, "Choose what closing the lid does", "Plugged in": "Do nothing".

## 2. The dashboard starts when you sign in

In **PowerShell**, all three lines together. They put a small file into your Startup folder:

```powershell
$file = Join-Path ([Environment]::GetFolderPath('Startup')) 'wlc-clipper.cmd'
Set-Content -Encoding ascii $file "@echo off", "title WLC Clipper - leave this window open", "wsl.exe -d Ubuntu-22.04 -- bash -lic ~/wlc-clipper/scripts/always-on.sh", "pause"
Get-Content $file
```

The last line shows the file's four lines. If `wsl --list` shows your Ubuntu under another name, or the project is in another folder, change them in it.

**Try it now:** stop the dashboard if it is running (Ctrl+C in its window), press Windows key + R, type `shell:startup`, press Enter, and double-click `wlc-clipper`. A window opens and prints `WLC Clipper dashboard: http://127.0.0.1:4517`.

**Leave this window open; minimise it.** Closing it stops the dashboard and every recording. Ubuntu, too, runs only while something is using it, and this window is that something.

To stop it on purpose, press Ctrl+C in the window. To stop it from starting by itself, delete the file from the Startup folder.

## 3. Windows restarts for updates

After a restart Windows waits at the sign-in screen, and **nothing starts until you sign in**. So before a weekend of matches:

1. Settings, Windows Update: install what is waiting, and restart.
2. Sign in, and see that the dashboard's window opens.
3. Settings, Windows Update, Advanced options, Active hours: set by hand, to cover the hours of the matches. Windows does not restart by itself in those hours.

## 4. The phone page

1. Install ngrok inside Ubuntu and connect it to your account: step 1 under "Once" in `docs/phone.md`.
2. Turn the page on, with your address that stays the same, so that a restart does not change it:

   ```bash
   cd ~/wlc-clipper
   printf '\nCLIPPER_PHONE=on\nCLIPPER_PHONE_HOST=%s\n' 'something.ngrok-free.app' >> .env
   ```

   Your own address is on https://dashboard.ngrok.com/domains.
3. Start the dashboard again: Ctrl+C in its window, then double-click the file in the Startup folder.

The phone is then also the way to see from anywhere that the notebook is running: the page opens, or it does not.

## 5. The test, before the first match

1. Restart Windows and sign in. The window opens by itself, and http://localhost:4517 works in Chrome.
2. Leave the notebook alone for two hours, with the lid as it will be. Then open the page on your phone, over mobile data. If it opens, the notebook stayed awake.
3. Record any live stream from your list for ten minutes ("Record live streams" on the Download page), and see that its row does not fall behind.

## Before each match day

- The notebook is plugged in, signed in, and its window is open.
- There is room on the disk: about 20 GB for a match of 8 streams, 60 GB for three at once.
- The matches are planned **on the notebook** (or on the phone page, which is the same). Plans do not sync, so a match planned on another PC is recorded there and not here.

## Updating

Only when nothing is being recorded:

1. Ctrl+C in the dashboard's window, and close it.
2. In Ubuntu:

   ```bash
   cd ~/wlc-clipper
   git pull
   npm install
   ```
3. Double-click `wlc-clipper` in the Startup folder.

## When it does not work

| What you see | What to do |
|---|---|
| The window says `npm: command not found` or `node: command not found` | Node was not found from this window. Open Ubuntu by hand and type `node --version`; if that works, send the window's text. |
| "There is no distribution with the supplied name" | `wsl --list` in PowerShell shows the right name. Put it in the file in place of `Ubuntu-22.04`. |
| "The dashboard is running already, in another window" | It is. Close this one. |
| "The dashboard ended by itself", again and again | The lines above it say why. Send them. |
| It was running, and later the page could not be reached and the window was gone | Windows restarted, or the window was closed. Sign in, and look at Settings, Windows Update, Update history. |
| Recordings have gaps of many minutes | The notebook slept. In Windows, Event Viewer, Windows Logs, System shows "The system is entering sleep". Do part 1 again. |
