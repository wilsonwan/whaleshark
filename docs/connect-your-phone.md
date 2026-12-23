# Connect your phone

The phone app does the same work as the desktop app.

**Do agents run on your Windows computer?** Then go to
[A Windows computer](#a-windows-computer).

The phone connects straight to a Linux computer, so the desktop app does not have to run, or even
exist.

You need Android 14 or later, and a Linux computer with an SSH server.
[Prepare the Linux computer](connect-a-computer.md#1-prepare-the-linux-computer) shows how to turn
it on and find the user name, the address and the fingerprint. The phone must be on the same
network, or both must use [Tailscale](connect-a-computer.md#from-outside-your-home).

## 1. Add the computer

**From your list**, when the phone is connected to one of your computers already: open **Settings**, then
**Connections**, and press **Connect** next to the other one. See
[Your computers on every device](your-computers-everywhere.md).

**With a code**, when you also have the desktop app and it is connected to that computer:

1. In the desktop app, open **Settings**, then **Connections**, and press **Add a phone** at that
   computer.
2. On the phone, press **Scan a code** in **Getting started**. Later, use **Menu**, then **Add a
   connection**, then **Scan a code**. No camera? Open **Details** in the desktop app, press **Copy
   as text**, and paste it into **Paste a code** on the phone.
3. Both now show a number. When it is the same, press **Let in** on the computer.

The phone connects by itself, so go on with step 4. The code works for five minutes.

**By hand**, for example when the computer has no screen:

1. In **Getting started**, press **Use address and password**. Later, use **Menu**, then **Add a connection**.
2. Fill in **User** and **Host**. Leave **Port** at 22.
3. Press **Add**. If Android asks whether Whaleshark may find and connect to nearby devices, press
   **Allow**. It needs this to reach a computer on your own network.

## 2. Sign in, if you added it by hand

Compare the fingerprint that the phone shows with the one of the computer, and press **Trust and
connect**. Then sign in with the password of your user on the computer.

The phone asks **Let this phone in without a password?** Press **Let in**, and you do not need the
password again, also not to install the server. The app does not store the password. If you press
**Not now**, each step below asks for the password again.

If the phone says that it could not be let in, or you do not want to use the password at all, add its
key by hand:

1. On the phone, open **Settings**, then **Phone key**.
2. Press **Copy** or **Share**, and send the line to a place where you can copy it on the computer.
   This line is not secret.
3. In a terminal on the computer, run this with your line between the quotes:

   ```sh
   mkdir -p ~/.ssh && chmod 700 ~/.ssh
   echo 'PASTE THE LINE HERE' >> ~/.ssh/authorized_keys
   chmod 600 ~/.ssh/authorized_keys
   ```

4. On the phone, connect again.

## 3. Install the server from the phone

The phone can install the server on the computer, and update it later.

1. In **Getting started**, press **Open the connection**. Later, press **Set up** where the phone says
   **Whaleshark is not installed**.
2. Press **Install the server**, then **Install**. Keep Whaleshark open until it finishes.
3. If it says that the server stops when you log out, press **Keep it running**.

If you see **This build of the app carries no server release**,
[install the server by hand](../CONTRIBUTING.md#install-the-server-from-a-checkout).

For an update, open **Settings**, then **Connections**, then the computer, then **Server**, and press **Update the server**. Choose **Update when idle** to
let running work finish first.

## 4. Agents, permissions, a project and notifications

- **Agents:** press **Install** next to an agent. Then press **Sign in** if it says **Signed out**.
- **How much may agents do without asking?** Choose what new sessions on this computer start with.
  **Full access** never asks. For a first try, choose **Ask for everything**. You can change it later
  in **Settings**, then **Sessions**.
- **Connect GitHub:** press **Sign in**, then **Get a code**. **Copy** the code, press **Open
  GitHub** and enter it there. Then come back to Whaleshark. If the computer has no
  GitHub tool yet, Whaleshark downloads it there first. Press **Skip** if you do not use GitHub.
- **Add a project:** under **New folder**, type a name to make an empty folder on the computer. Under
  **Existing folder**, choose one that is already there.
- **Allow notifications** tells you when an agent needs you. **Allow background use** makes them
  come on time.

Then start a session, as in [Get started](get-started.md#start-a-session).

## See which phones are connected

In the app on a computer, open **Settings**, then **Connections**. A computer's row names the phones
that are connected to it now. Under **Phones**, each phone has one row, with a green dot while it is
connected. Open the row to see each of its computers, and press **Remove** to take its key away there.

**Added by hand** means that Whaleshark did not add the phone's key to that computer. Such a phone
shows only while it is connected, and has no **Remove**. To take its key away, delete its line from
`~/.ssh/authorized_keys` on that computer.

## A Windows computer

This is new. It was tried on a test computer with Windows Server, but not yet with a real phone and a
person's own computer.

You need no terminal, and nothing from step 1 to 3 above. The phone must be on the same network as
the computer, or both must use [Tailscale](https://tailscale.com/download).

**The phone can connect only while Whaleshark runs on the computer**, and the computer is awake. To
close the window and still connect, [keep it running](#keep-whaleshark-running).

1. On the computer, open **Settings**, then **Connections**, and press **Add a phone**.
2. Read what the phone will be able to do, and press **Continue**. Add only your own phone.
3. Press **Yes** when Windows asks for permission. It names **Windows PowerShell**, a part of Windows
   that Whaleshark uses for this. This lets phones through the firewall of Windows,
   to Whaleshark only. If Windows has a rule that blocks Whaleshark, the app says before that this
   turns it off.
4. Wait for the code. The first time, Linux gets an SSH server for phones, which takes a minute or
   two.
5. On the phone, press **Scan a code** in **Getting started**. Later, use **Menu**, then **Add a
   connection**, then **Scan a code**.
6. Both show a number. When it is the same, press **Let in** on the computer.

Then go on with [step 4](#4-agents-permissions-a-project-and-notifications).

### Keep Whaleshark running

After the first phone is let in, the app offers **Keep running in the background**. You can also turn
it on later in **Settings** of Whaleshark, then **Windows**.

Whaleshark then stays next to the clock of Windows when you close its window, and starts when you
sign in. Phones can connect, and automations run. Click its icon to open the window. Windows can hide
the icon behind the small arrow there.

To stop it, right-click the icon and choose **Quit**. Agents that are working finish first.

### When Windows counts your network as public

Windows calls each network private or public, and keeps other devices out on a public one. Many home
networks are marked as public by mistake. **Add a phone** says so when it matters. At home, do one of
these:

- **Make the network private.** In the settings of Windows, open **Network & internet**, then your
  Wi-Fi or Ethernet network, and choose **Private network**. This is the better choice, because it
  counts for this network only.
- **Choose "Phones on this network may connect too"** in **Add a phone**. This then holds for every
  public network that the computer joins, also the one in a café. Others there can reach the door for
  phones, but only a phone that you let in gets through it. To take this back, open **Settings** of
  Whaleshark, then **Windows**, press **Stop allowing**, and press **Yes** when Windows asks.

### After an update of Whaleshark

Windows lets in one version of the program. After an update, Whaleshark asks once whether Windows may
let phones in to the new version. Press **Allow**, then **Yes** when Windows asks. The phones that you
let in connect again, and what you chose about public networks stays.

If you pressed **Later**, the same button is in **Settings**, then **Connections**.

### What this changes, and how to undo it

- The door for phones is open only while a code is shown or a phone is let in. When you remove the last
  phone under **Connections**, the door closes and the SSH server for phones goes from Linux. An SSH
  server that you had yourself stays as it is.
- The rules in the firewall of Windows stay, also after you remove Whaleshark, because removing them
  needs an administrator. They name only the Whaleshark program, so they let nothing in without it.
  To delete them, press Start and open **Windows Defender Firewall with Advanced Security**, choose
  **Inbound Rules**, and delete those that start with **Whaleshark phones**. If phones are still let
  in, they cannot connect until you press **Add a phone** again.
- When you turn **Keep running in the background** off, or remove Whaleshark, it no longer starts when
  you sign in.
