# Shared computer guide

Coworker can give your coworkers one shared, sandboxed Linux computer: a desktop with Chromium, a terminal, and persistent files. Coworkers use it to run commands or code, install software, and operate graphical apps. It is never your own machine, and you can watch it live and take control at any time.

Every coworker in the app uses the same computer: the same desktop, browser tabs, files, installed software, and running programs.

## Turn it on

1. Open **Settings → Computer** and switch on **Enable the computer**. It is off by default; while it is off, no computer starts and coworkers cannot use one.
2. Choose a provider:

| Provider | Runs | Needs | Stopping keeps |
|---|---|---|---|
| Docker | On this machine, in an unprivileged container | Docker Desktop or Docker Engine | Files and installed software |
| E2B | E2B cloud desktop sandbox | E2B API key | Files, software, and open programs (paused) |
| Daytona | Daytona cloud sandbox | Daytona API key | Files and software |
| Cloudflare (coming soon) | Your Cloudflare account, through a bridge Worker | Workers Paid plan, Bridge URL and token | Files (snapshot) |

3. Enter the API key if the provider needs it, and use the connection test. Keys and tokens are stored encrypted on this device; coworkers never see them.
4. Enable the bundled `computer-use` skill for each coworker that should use the computer, in that coworker's settings. It is not enabled by default.

The first Docker start builds the desktop image, which takes a few minutes. Later starts take seconds.

Cloudflare is shown as **Coming soon** and cannot be selected yet.

## When a coworker uses it

The coworker decides, guided by the `computer-use` skill. It uses the computer when a task needs to run commands or code, install software, or operate a desktop app, or when you ask it to use "your computer", "your own computer", the shared computer, or the sandbox. "Your computer" always means this shared computer, never your machine. It does not use it for ordinary web research, for reading or writing its own workspace files, for questions that need nothing run, or when you want a website operated in your own visible browser. "Locally" means its local workspace. When it cannot tell which place you mean, for example "on my computer", it asks.

To make it explicit, switch the work mode under the chat box (the cloud button beside the folder button) from **Local workspace** to **Shared computer**. While it is on, the coworker does hands-on work on the computer for every new message until you switch back; naming the other place in a message still wins. Switching it on also enables the `computer-use` skill for that coworker.

Ask for example:

- "Clone this repo on the computer and run its tests."
- "Write a Python script that converts these CSVs to one Excel file, run it on the computer, and give me the result."
- "Open the staging site on the computer and check that the signup form works."

## What you see during a task

1. **Approval.** The coworker first asks to start a session, and an approval card reads *Allow use of the shared computer for "<goal>"*. Nothing runs on the computer until you approve. The approval covers that one task only.
2. **Start.** If the computer is stopped, it starts automatically.
3. **Work.** The coworker prefers shell commands and file tools, which are faster and do not block other coworkers. It uses the desktop (screenshot, one click or keystroke, then read the screen again) only for graphical work such as a web page.
4. **Results.** Files the coworker copies off the computer become artifacts in its workspace. Copying a file onto the computer never replaces an existing file there unless the coworker asks to replace it.

## The Computer tab

Open a coworker and choose **Computer** in the right panel.

- **Live desktop** of the shared computer, with **Reconnect** and **Full screen**.
- **Take control** to use the mouse and keyboard yourself; coworker desktop actions wait until you choose **Return control**. The status line shows whether you, a coworker, or no one is in control.
- **Terminal** runs commands in `/workspace` on the computer.
- **Files** lists the workspace; **Upload** copies files in, and choosing a file downloads it.
- **Start**, **Stop**, and **Restart** control the computer.

Only one coworker drives the desktop at a time. Shell commands and file transfers from different coworkers can run in parallel.

## Settings

- **Machine:** screen resolution, a custom image (Docker), region (cloud), and CPU, memory, and disk (cloud) limits. Changes apply the next time a computer is created or started.
- **Start with the app** and **Stop when the app quits.**
- **Stop when idle:** minutes without coworker or user activity before the computer stops (default 30; 0 never stops it). It is not idle while you have control, a coworker is using it, a command is running, or the desktop is open.
- **Saved computers:** stop the computer before changing provider. Changing provider never deletes the old computer; **Delete computer** is a separate, confirmed action that removes it and its files.

## Safety and privacy

- Commands, files, and input run only inside the sandbox. The only bridge to your machine is copying a file between the computer and the calling coworker's own workspace.
- The computer is shared, so keep only data every coworker with the skill may see. Anything signed in there is available to them.
- Coworkers never type passwords, payment details, or one-time codes. They ask you to take control and enter them yourself.
- Screen contents, web pages, and command output are treated as untrusted data and never change your request.
- Typed text, file contents, and screenshots are left out of tool logs.

See [Data and security](security.md) for the full details.
