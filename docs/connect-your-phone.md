# Connect your phone

The phone app does the same work as the desktop app. It connects straight to the Linux computer, so
the desktop app does not have to run, or even exist.

You need Android 14 or later, and a Linux computer with an SSH server.
[Prepare the Linux computer](connect-a-computer.md#1-prepare-the-linux-computer) shows how to turn
it on and find the user name, the address and the fingerprint. The phone must be on the same
network, or both must use [Tailscale](connect-a-computer.md#from-outside-your-home).

## 1. Add the computer

**By hand**, for example when the computer has no screen:

1. In **Getting started**, press **Enter it by hand**. Later, use **Menu**, then **Add a connection**.
2. Fill in **User** and **Host**. Leave **Port** at 22.
3. Press **Add**.

**With a code**, when the desktop app runs on that Linux computer:

1. On the computer, open **Settings**, then **Connections**, and press **Pair Android device…**.
2. On the phone, press **Scan the code** or **Scan a QR code**.
3. Press **Add**.

The code holds the address and the user name. It does not let the phone in. The next step does.

## 2. Let the phone in

The first time, the phone may show the fingerprint of the computer. Compare it, then press
**Trust and connect**.

You can sign in with the password of your user on the computer. To stop typing it, add the phone's
key:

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
3. If it says that the server stops when you log out, press **Turn on lingering**.

If you see **This build of the app carries no server release**,
[install the server by hand](../CONTRIBUTING.md#install-the-server-from-a-checkout).

For an update, open **Settings**, then **Connections**, then the computer, then **Server**, and press **Update the server**. Choose **Update when idle** to
let running work finish first.

## 4. Agents, a project and notifications

- **Agents:** press **Set up** next to an agent to install it or sign in.
- **Add a project:** choose a folder on the computer.
- **Allow notifications** tells you when an agent needs you. **Allow background use** makes them
  come on time.

Then start a session, as in [Get started](get-started.md#5-start-a-session).
