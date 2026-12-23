# Get started

This page uses the desktop app. With only a phone, start with
[Connect your phone](connect-your-phone.md) and come back for the
[first session](#5-start-a-session).

## 1. Install the app

Follow [Install](../README.md#install) for your system.

## 2. Get a server

The app opens **Getting started** the first time. **Help**, then **Getting started**, opens it again.

**On Linux**, press **Install the server** and confirm. The server starts now, and again each time
the computer starts. It keeps working when you close the app.

**On Windows**, the server runs in Linux, which you add once. Press **Set up Linux on this
computer**; [Linux on Windows](#linux-on-windows) says what that does. Then press **Install the server** and confirm. It is
downloaded, and starts each time you open the app. If you have more than one Linux system, choose
one under **Linux system**.

- If the app says that systemd is off, press **Turn it on**. This restarts that Linux system, so save
  your work in it first. Windows does not restart.
- When you close the app, agents that are working finish first. Then the server stops. Automations do
  not run while the app is closed or Windows sleeps.

Do you have a Linux computer as well? You can [connect to it](connect-a-computer.md) instead.

## 3. Get an agent ready

1. Open **Settings**, then **Agents**.
2. Press **Install** next to the agent you want, then **Start**.
3. Press **Sign in**, then **Start**, and follow the steps.

You need an account with the company that makes the agent. One agent that says **Ready** is enough.
[Agents](agents.md) says more.

## 4. Add a project

A project is a folder with your code, on the computer with the server.

- **Open a folder** takes a folder that is already there.
- **Clone by URL** gets a copy from a Git address, for example from GitHub.
- **Choose a Windows folder…**, on Windows, takes a folder that you see in File Explorer. Agents and Git
  are much slower there than in a folder in Linux, so **Clone by URL** is the better start for a big
  project.

The agent can change the files in this folder. Use Git, or keep a copy, so that you can go back.

## 5. Start a session

1. Press **New session** and choose your project.
2. Choose how much the agent may do without asking. New sessions start in **Full access**, which
   means that it never asks. For a first try, choose **Ask for everything** if the agent has it.
   To choose, press the name of the agent and model.
3. Write what you want, for example: "Explain what this project does. Do not change anything."
4. Press **Send**.
5. If Whaleshark asks **Trust this folder?**, press **Trust** only if you know where the folder
   comes from. A trusted folder may run its own agent settings and tools.

Next: [Working in a session](working-in-a-session.md).

## Linux on Windows

Windows 11 can have Linux in it. The part that does this is called WSL 2 and comes from Microsoft.

Whaleshark sets it up for you:

1. Press **Set up Linux on this computer**, then **Set up Linux**. This downloads about 760 MB.
2. Press **Yes** when Windows asks for permission.
3. If Windows needs a restart, save your work and press **Restart Windows**. Whaleshark opens again
   after you sign in, and goes on by itself. It also goes on if you close it in between.

This adds Ubuntu, a Linux system, with a user named after your Windows user. That user has no
password, and Linux does not ask for one before a program changes the system. Agents run as that user,
so they can change everything in that Linux. As in any Linux on Windows, programs in it can also reach your Windows files and start Windows programs.

**You already have Linux in WSL 2?** Whaleshark uses it and sets up nothing.

If Whaleshark says that virtualisation is off, it has to be turned on in the settings that the computer
shows before Windows starts. The maker of the computer explains how. On a computer from work, ask the
people who manage it.
