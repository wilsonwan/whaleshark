# Webhooks

When someone opens an issue, you can have an agent read it and suggest a fix. When a build fails,
you can have it find out why. The site sends a message, called a delivery, to your [hub](hub.md).
Nothing goes through a server of ours.

Webhooks are off until you switch them on. Anyone who knows the secret can start work on the hub,
and text from outside can try to mislead the agent.

## Make one

1. Open **Automations** in the desktop app and choose **Start a session when something happens elsewhere**.
   You can also search for **Open webhooks**. Choose the hub at the top.
   **Webhooks** appears in the sidebar while its page is open, or when a connected computer
   has a webhook or has receiving switched on.
   Only the hub receives deliveries. The folder and the sessions stay there too.
2. Switch on **Receive webhooks**. Choose who can reach the hub below it.
3. Press **New webhook**. Give it a name and write what you want the agent to do.
4. Choose a Git folder with at least one commit, the agent, model, thinking level and permissions.
   Each run starts a new session in its own worktree. Full access is unavailable.
5. Choose **GitHub** or **Other**, switch **On** and press **Save**.
6. Copy the secret right away. If the address is still pending, press **Done**, finish setup on the hub
   and open the webhook to copy its address. You see the secret only once. If you lose it,
   open the webhook and press **New secret**. The old one stops working as soon as you replace it.

You can have 20 webhooks. Each allows 10 runs an hour at first. Choose from 1 to 60 in **Edit**.

## Who can reach the hub

- **On** and the computer’s name lets a program on the hub send deliveries.
- **My Tailscale network** lets devices on your own network reach it.
- **Anyone with the address** lets a site such as GitHub.com reach it over the internet.
  Every delivery still needs a signature.

For the last two, follow the steps to sign in to Tailscale and allow what it asks for.
Check the name before you press **Use this name**. It can stay in public certificate lists for good.
With public access, Tailscale passes on the connection. It cannot read the delivery.

The hub listens only while **Receive webhooks** and at least one webhook are on. Guest links have
their own switch. If you change who can reach the hub, check the address at the sender again.

Signing out of Tailscale switches webhooks off. Switch them back on in **Webhooks** to receive
deliveries on the hub. To receive them from outside the hub, sign in again.

## At GitHub

Open **Settings** in the repository, then **Webhooks** and **Add webhook**. Paste the address in
**Payload URL**, choose **application/json** and paste the secret in **Secret**. Choose the events
you want, such as **Issues**, and press **Add webhook**.

## At another sender

Send a POST with a JSON body. Set `X-Webhook-Timestamp` to the Unix time in seconds, within five
minutes of the hub’s clock. Join those same digits, a dot and the exact bytes of the body.
Use the secret as the key for HMAC-SHA256 of those bytes. Set `X-Webhook-Signature` to `sha256=`
followed by the result in hex.

You can put the event name in `X-Webhook-Event` and a delivery ID in `X-Webhook-Id`. Use the same
ID if you have to send the same delivery again. The body can be up to 256 KB.

## Choose what starts work

For a new issue, enter `issues` in **Events**. Press **Add condition**, enter `action`, choose
**is** and enter `opened`. To look at the first label, use `issue.labels.0.name`.
You can also choose **is not**, **contains** or **exists**. A missing value fails all four.

Leave **Events** empty for any event, or give up to ten names. For GitHub, separate them with commas.
For **Other**, put each name on its own line. Changing the sender keeps the names you entered.
If a name contains a comma, keep using one line per name even when you switch to GitHub.
Any one of those names will do. All the conditions must match. You can have ten.

The agent gets your prompt first, then the event and the JSON marked as data from outside.
The hub cuts the outside data at 32 KiB and says when it did. You can name a value in your prompt, such
as `{{issue.title}}`. Its value goes with the data after your instructions.

## Group rapid updates

On desktop or phone, open the webhook and choose **Edit**. Below the filters, enter a path such
as `issue.id` in **Group by**. Set **Wait (seconds)** to a whole number from 10 through 3,600.
The default is 120. Leave the path blank to start each matching delivery immediately.

For example, the first update to issue 42 at 10:00 starts a two-minute wait. If nine more
updates arrive for that issue before 10:02, the agent gets only the last one at 10:02.
The next update at 10:02 starts a new wait. Issue 43 gets its own wait. Each wait reserves
one run against the hourly limit. Repeated delivery IDs and updates that fail the filter
cannot replace a waiting update.

Use a string, number or boolean as the group value. The number `42` and the string `"42"`
are separate groups. If the value is missing, null, blank, an array or an object, a matching
delivery starts immediately. The hub remembers waits across a restart. Switching off cancels them.
A waiting delivery cannot start under settings you changed after it arrived.

## Try a delivery

Open a saved webhook and choose **Try sample**. Enter an optional event name and a JSON body.
For example, try `issues` and `{"action":"opened","issue":{"id":42}}`. Press **Preview** to see
which rule failed, or whether the delivery would start immediately or wait, along with the
proposed message. This checks your saved rules without contacting the sender, creating a
session, adding history or using a run.

## See what happened

Open the webhook. **Deliveries** shows the newest requests first. A waiting row shows when
the wait ends. If a newer delivery takes its place, the row says so. Press a row for the
outcome, the message actually sent, the event, delivery ID and timestamp headers when available,
and the received body. Press the session link to open the work. Press Back or Escape to return.
The list and open detail update as deliveries arrive and work starts.

Wrong signatures get a count only. The hub keeps the last 100 deliveries for up to 30 days.
Only signed bodies up to 64 KiB are kept. Older records can lack headers or the sent message.
For a completed delivery with a retained body, **Start again** skips the wait and uses a fresh
session and worktree. It still counts against the hourly limit.

If grouping, details or samples are missing, update both the app and the hub. You can still
edit a webhook from an older app without changing its grouping.

Switch off one webhook in the list, or switch off **Receive webhooks** to stop them all.
