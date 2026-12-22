# Whaleshark for Android

## Update the app

The app asks GitHub once a day for a newer release. **Settings → About** turns that off and has
**Check now**. When there is a newer version, the home list and About offer **Download and install**.
**Release page** stays as the other way. **What's new** in About shows the notes of the version you
have.

The first time, Android asks you to allow Whaleshark to install apps. The app opens that settings
page and goes on when you come back. Android may also ask you to confirm the update. Whaleshark
closes to install it. Your connections and settings stay, and sessions keep running on the server.
An update waits for dictation, a voice conversation or an upload to finish.

The app downloads the APK only when the owner's signature on the release's `SHA256SUMS` is good. It
takes only the APK's line from that list, so a later release may hold other files. It
installs the APK only when it matches that list and is a newer build of the same app with the same
signing certificate. The public key for this is `apps/desktop/release-key.pub`, packed in the APK. A
build without the key, and every debug build, offers only the release page.

Whaleshark Nightly is a separate app with its own updates. It learns of the newest nightly from
`nightly.json` in the `nightly-feed` pre-release, and moves only to a newer nightly. That file is not
trusted: the update must pass the same checks, with `apps/desktop/nightly-key.pub` as the key, and
its version code must be the one that belongs to its version. The stable app accepts neither that key
nor a nightly.

Old nightlies are removed after a while, with their server archives. A nightly app whose archive is
gone cannot install a server until you update it.

## Report a problem

**Settings → About → Report a problem** fills in a new GitHub issue in your browser, where you check
it and send it. It can include the app's version, the Android version, and each connection's server
and agent versions. **Copy details for a bug report** copies the same details. Connections are named
by number, without their names or addresses. The app sends nothing itself.

## Check an APK yourself

Do this for the first install, or when you update by hand.

Download the APK and its `.sha256` file from the release. From that directory, run
`sha256sum --check whaleshark-android-0.0.1.apk.sha256`, replacing `0.0.1` with the release version.

To check who signed it, use `apksigner` from the Android SDK Build Tools.

```sh
apksigner verify --print-certs --min-sdk-version 34 whaleshark-android-0.0.1.apk
```

Install the APK only if the command succeeds, it reports exactly one signer, and
`Signer #1 certificate SHA-256 digest` matches the single line in
`apps/android/signing-certificate.txt` in this repository.
