# Connect a computer

The app reaches another computer over SSH, a common and safe way to work on a computer from a
distance. You need a Linux computer that is on, and a user name and password for it.

On a phone, read [Connect your phone](connect-your-phone.md). To run agents on the Windows computer in
front of you, you do not need this page. [Get started](get-started.md#1-computer) is enough.

Is one of your other devices connected to that computer already? Then you may not need this page either:
see [Your computers on every device](your-computers-everywhere.md).

## 1. Prepare the Linux computer

Turn on its SSH server. In a terminal **on the Linux computer**:

Ubuntu or Debian:

```sh
sudo apt install openssh-server
sudo systemctl enable --now ssh
```

Fedora:

```sh
sudo dnf install openssh-server
sudo systemctl enable --now sshd
```

Then write down three things:

```sh
whoami
hostname -I
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

The first line is your **user name**. The second starts with the **address**, such as
`192.168.1.20`. The third holds the **fingerprint**, which starts with `SHA256:`. You compare it later.

## 2. Make a key

A key lets you in without typing a password each time. It has two halves. The private half stays on
your computer. The public half, the file that ends in `.pub`, goes to the Linux computer.

**On the computer with the app**, open a terminal. On Windows, open PowerShell.

```sh
ssh-keygen -t ed25519
```

Press Enter to accept the suggested file. If it says that the file already exists, answer `n` and
use the key you have. A passphrase protects the key if someone gets the file. Whaleshark asks for
it when it connects.

## 3. Copy the key

Put your own user name and address in place of `sam` and `192.168.1.20`.

From Linux:

```sh
ssh-copy-id sam@192.168.1.20
```

From Windows, in PowerShell, as one line:

```powershell
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh sam@192.168.1.20 "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
```

The first time, SSH shows a fingerprint. If it is the one you wrote down, type `yes`. Then type the
password of the Linux computer. Nothing shows while you type.

## 4. Add the connection

1. Open **Settings**, then **Connections**, and press **Add a connection…**.
2. Type the address under **Host** and the user name under **User**. Leave **Port** and
   **Identity file** empty.
3. Press **Save**.
4. If the app shows **First connection**, open **How to check** and compare the fingerprint, then press
   **Trust and connect**.
5. If the server is not there yet, the app installs it by itself. The row says which step it is at. You
   can go on working meanwhile, or press **Cancel**.
6. When the computer is ready, a page says so. It shows the agents there, each ready or with a button to
   install it or to sign in, and folders that you can add: those of your other computers, and
   those where agents worked before. If it is the only computer of an app that has no server of its own,
   the page also shows under **Permissions** how much agents may do there without asking. You need not
   choose anything. Press **Done**.

If the install fails, the row says why. Press **Try again** when that is solved. The app also tries
again by itself after a while, and when a lost connection is back or you open the app again, until it
has worked once or you press **Cancel**.

If the server has stopped, press **Repair** in the computer’s row. This replaces the service and
starts the server. If the app has a newer server, it installs that version.

If it says **This build of the app carries no server release**,
[install the server by hand](../CONTRIBUTING.md#install-the-server-from-a-checkout) and press
**Try again**.

If you see **The server stops when you log out**, press **Keep it running**. The server then keeps
running when you are away.

If you removed the server service, press **Install the server** to set it up again. This also works
if you have updated the app since then.

Later the app also keeps that server new. See
[Updates of the server](connect-your-phone.md#updates-of-the-server).

## From outside your home

The address above works only on your own network. [Tailscale](https://tailscale.com/download) is the
easy way from anywhere. It joins your computers in one private network.

1. Install Tailscale on both computers and sign in to the same account.
2. On the Linux computer, run `tailscale ip -4`. It shows an address that starts with `100.`.
3. Use that address as **Host**.

Did you add the computer with its address at home? Then you need no second connection. While the app is
connected, it learns every address of the computer on your network and in Tailscale, and it uses the one
that works. At home that can be the local address, elsewhere the one of Tailscale. Open the row of the
computer in **Connections** to see its addresses and which one is in use.

The app uses such an address only when the computer there shows a host key that you accepted before. It
never asks for a password there. So this needs a key, or Tailscale SSH, that lets you in without one.

Do not open the SSH port in your router. You do not need to.

If one computer at home is always on and can be reached from outside, it can also
[lead your devices to the others](hub.md#reach-a-computer-through-the-hub).
