# Connect your phone

The phone app does the same work as the desktop app. It connects straight to the Linux computer, so
the desktop app does not have to run, or even exist.

You need Android 14 or later, and a Linux computer with an SSH server.
[Prepare the Linux computer](connect-a-computer.md#1-prepare-the-linux-computer) shows how to turn
it on and find the user name, the address and the fingerprint. The phone must be on the same
network, or both must use [Tailscale](connect-a-computer.md#from-outside-your-home).

A phone cannot reach a server that runs in Linux on a Windows computer yet.

## 1. Add the computer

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

1. If the phone says **Whaleshark is not installed**, press **Set up**.
2. Press **Install the server**, then **Install**. Keep Whaleshark open until it finishes.
3. If it says that the server stops when you log out, press **Keep it running**.

If you see **This build of the app carries no server release**,
[install the server by hand](../CONTRIBUTING.md#install-the-server-from-a-checkout).

For an update, open **Settings**, then **Connections**, then the computer, then **Server**, and press **Update the server**. Choose **Update when idle** to
let running work finish first.

## 4. Agents, permissions, a project and notifications

- **Agents:** press **Set up** next to an agent to install it or sign in.
- **How much may agents do without asking?** Choose what new sessions on this computer start with.
  **Full access** never asks. For a first try, choose **Ask for everything**. You can change it later
  in **Settings**, then **Sessions**.
- **Add a project:** choose a folder on the computer.
- **Allow notifications** tells you when an agent needs you. **Allow background use** makes them
  come on time.

Then start a session, as in [Get started](get-started.md#start-a-session).
