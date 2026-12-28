# Release Whaleshark

Only the repository owner makes a stable release. A signed tag starts a build and GitHub
creates a draft. The owner reviews the files, signs the checksums on a trusted
computer and publishes the release on the GitHub website. [Nightlies](#nightlies) are
published from `main` without anyone's approval.

## Prepare Android signing once

On a trusted computer, generate a permanent RSA 4096 signing key with the JDK's
`keytool`. Choose a strong password at the prompt. For example, in a private
directory outside the checkout, run

```sh
keytool -genkeypair -keyalg RSA -keysize 4096 -validity 10000 \
  -storetype PKCS12 -keystore whaleshark.p12 -alias whaleshark
```

Keep two offline backups of the keystore and the information needed to unlock it.
Keep the keystore and passwords out of sessions, logs and the repository.
The same key is needed to update an installed APK.

On GitHub create the `release` environment. Restrict deployments to the `main`
branch and `v*` tags. Require the owner as reviewer and allow self-review so
the sole owner can approve a run. Set these secrets **only in that environment**.

| Secret                           | Value                                                       |
| -------------------------------- | ----------------------------------------------------------- |
| `ANDROID_RELEASE_KEYSTORE`       | The keystore encoded as a single line of base64             |
| `ANDROID_RELEASE_STORE_PASSWORD` | The store password                                          |
| `ANDROID_RELEASE_KEY_ALIAS`      | The alias, e.g. `whaleshark`                                |
| `ANDROID_RELEASE_KEY_PASSWORD`   | The key password, the same as the store password for PKCS12 |

Extract the public certificate fingerprint on the trusted computer. Check that
`keytool` succeeds before calculating the digest.

```sh
keytool -exportcert -keystore whaleshark.p12 -alias whaleshark -file signing.der
sha256sum signing.der
```

Provide only the 64 lowercase hexadecimal digits and a final LF for a reviewed
change to `apps/android/signing-certificate.txt`. Once it reaches `main`, run
**Android release** manually on that reviewed branch with the version without
`v`. Check the commit before approving. Verify the APK as described in the
[Android README](apps/android/README.md) before the first tag.

## Prepare the release key and tag rules once

Use a separate Ed25519 key for release checksums. Keep it independent of the
Android and commit signing keys. On a trusted computer run

```sh
ssh-keygen -t ed25519 -C whaleshark-release -f ~/.ssh/whaleshark_release
```

Choose a passphrase. Keep two offline backups. The private key never goes to
GitHub or a session. Provide only the public line from `whaleshark_release.pub`
for a reviewed change to `apps/desktop/release-key.pub`. The desktop and Android
apps both carry this key and update themselves only to releases it signed. Losing
it requires a manual update of both to trust a replacement.

While the file does not exist, the Android app offers only the release page. Once
it exists, a malformed key stops the Android build, and the release check refuses an
APK that does not carry exactly this key.

Create an active tag ruleset for `v*`. Restrict creation, updates and deletion,
and give bypass permission only to the repository administrator. Confirm both
the tag restrictions and environment approval before tagging.

## Prepare a version

The root `package.json` owns the version. On a branch, use
`pnpm version:set <version>` to update it, the desktop and server manifests,
and `apps/android/version.txt` together. Each part of `major.minor.patch` must be
0 to 999, with no leading zeroes or suffix. The Android version code must be
positive. The protocol major is independent.

If a rename fails part-way through, the command lists the files that still
need updating. Check the diff of all four files. To finish, set just the
version in each listed file to the requested value. To go back, restore just
the version in the files already changed to its previous value. Preserve any
unrelated edits. Run `pnpm version:set` with the chosen version once all four
agree, then check the diff again. The command refuses mismatched inputs.

Review all four values in a pull request. Check that **Release rehearsal: stable** builds
both server archives, the two programs that connect guest links to Tailscale, the
AppImage, the Windows installer and a throwaway-signed test APK, then checks the draft files. Its one-day artefacts are for testing only.

Run `pnpm test:deep` and then `pnpm test:deep:phone` on the commit to release, on Linux and with
nothing else heavy on the computer. They run the second group of tests, which the checks on GitHub
leave out, and each ends with a list of what failed. Do not tag before both lists are empty.

## Make a draft

After both public files and the intended version reach `main` and checks pass,
verify the reviewed commit on `main`. Sign the tag on that exact commit with
your Git signing key. Verify the signature against your trusted signing key and
check the target commit before pushing only the tag. For the first release, replace
`<reviewed-commit>` with that commit's full ID.

```sh
git tag -s v0.0.1 <reviewed-commit> -m "Whaleshark 0.0.1"
git verify-tag v0.0.1
git rev-parse 'v0.0.1^{commit}'
```

Stop if the signature or target is wrong. Once both checks pass, run
`git push origin refs/tags/v0.0.1`.

The workflow checks that the tag matches the four version files, the tag and
checkout point to the event commit, and that commit is reachable from
`origin/main`. It does not verify the tag signature or who pushed it. The
owner's signature check and the tag ruleset provide those safeguards.

Approve the Android signing job only for that commit. Each desktop carries the
same server list. The APK carries the corresponding checksums and download URLs.
The Windows installer has no Windows code signature.

If a job fails, inspect the run and the Releases page before considering a rerun.
A failed upload can leave a partial draft. The workflow refuses to replace a
draft or published release and stops if it cannot confirm absence, including
when the repository has more than 1,000 releases. Intermediate builds last seven
days. The draft files and APK artefacts last 30 days. The separate Android
mapping lasts 90 days and stays out of the release.

## Review, sign and publish

1. Download the ten draft assets into an empty folder. Expect the AppImage,
   Windows installer, APK and its `.sha256`, two Linux server archives (x64 and
   arm64), two `whaleshark-guest-way` programs (x64 and arm64),
   `server-release.json` and `SHA256SUMS`.
2. From a trusted checkout of the tag with the pinned tools and dependencies
   installed, run `pnpm release:check --unsigned-draft <folder>`. This checks the
   files against the checkout version and reports that the draft is unsigned.
   Review the files before signing.
3. In the download folder on the trusted computer run
   `ssh-keygen -Y sign -f ~/.ssh/whaleshark_release -n whaleshark-release SHA256SUMS`.
4. From the checkout run `pnpm release:check <folder>`. It authenticates the
   checksums with the checkout's key before checking all nine payloads.
5. Upload only `SHA256SUMS.sig` to the draft. Verify the eleven assets and publish
   on the GitHub website. Without a valid signature neither the desktop app nor
   the Android app updates to the release.
6. After the first release, replace the paragraph that starts with "There is no release to download
   yet" in the [README](README.md#install) with a link to the
   [Releases page](https://github.com/wilsonwan/whaleshark/releases).

## Nightlies

The **Publish a nightly** workflow builds the head of `main`, signs it with the nightly keys,
publishes it as a pre-release and then points `nightly.json` in the `nightly-feed` pre-release at
it. The newest 30 nightlies stay; older ones are deleted with their tags. The workflow runs

- when a `check` run on `main` ends, so a commit gets its nightly right after it passed;
- every ten minutes, for a commit that passed less than three hours after the newest nightly. The
  first of these runs after the three hours builds it. GitHub starts them late or drops them when
  it is busy, sometimes for hours, and guarantees no limit;
- when it is started by hand on `main`, for example to not wait for the other two.

A run builds nothing, and says why in its summary, when `NIGHTLY` is not `on`, `main` has not
changed since the newest nightly, the commit does not count as checked, or `main` moved on
after the run started. Only a run started by hand builds sooner than three hours after the
newest nightly. Runs wait for each other. A failed run needs no clean-up: the next run removes
what it left and tries again. If nightlies keep failing, [pause them](#pause-nightlies) until the
cause is repaired. GitHub switches a schedule off after 60 days without activity in a public
repository; enable the workflow again on its page.

A push to `main` runs every `check` job, one run at a time: a run that waits gives its place to a
newer one, which also checks the commits of the run it replaced. A commit counts as checked only
when its own run passed and the newest result of every job on `main`, up to that commit, is a
success. A job that failed, was cancelled or is still running blocks nightlies until it passes in
a later run on `main` or is run again. The summary names the job and the commit: open that
commit's `check` run and run its failed jobs again, or merge a repair. The search goes back to
the newest nightly, and at most 100 commits.

### Set up nightlies once

1. On a trusted computer, make both keys outside the checkout. The nightly signing key has no
   passphrase, because the workflow uses it unattended. Use neither key for anything else.

   ```sh
   ssh-keygen -t ed25519 -N "" -C whaleshark-nightly -f ~/.ssh/whaleshark_nightly
   keytool -genkeypair -keyalg RSA -keysize 4096 -validity 10000 \
     -storetype PKCS12 -keystore whaleshark-nightly.p12 -alias whaleshark-nightly
   ```

   Keep offline backups of both. Commit the public line as `apps/desktop/nightly-key.pub`, and
   the certificate's SHA-256, taken as in
   [Prepare Android signing once](#prepare-android-signing-once), as
   `apps/android/nightly-signing-certificate.txt`.

2. Create the `nightly` environment. Restrict deployments to the `main` branch and require no
   reviewer. Set these secrets **only in that environment**.

   | Secret                           | Value                                           |
   | -------------------------------- | ----------------------------------------------- |
   | `NIGHTLY_SIGNING_KEY`            | The text of the private key file                |
   | `ANDROID_NIGHTLY_KEYSTORE`       | The keystore encoded as a single line of base64 |
   | `ANDROID_NIGHTLY_STORE_PASSWORD` | The store password                              |
   | `ANDROID_NIGHTLY_KEY_ALIAS`      | The alias, e.g. `whaleshark-nightly`            |
   | `ANDROID_NIGHTLY_KEY_PASSWORD`   | The key password                                |

3. Exclude `v*-nightly.*` from every tag ruleset, so that the workflow can create and delete
   nightly tags. Keep updates and deletion restricted for every other tag, `nightly-feed` too.
   The workflow must be able to create `nightly-feed` once.
4. Set the repository variable `NIGHTLY` to `on`, then run the workflow by hand on `main`.

### Pause nightlies

Set `NIGHTLY` to `off`. The next run builds nothing. A run that already started goes on, so
cancel it if it must not publish. Set the variable to `on` to go on.

### Pull a bad nightly

1. Pause nightlies, or the workflow may publish the same commit again.
2. Delete the release with its tag: `gh release delete v<version> --cleanup-tag`.
3. Leave `nightly.json` alone. The workflow never uses a version again that it named, so the
   next nightly is newer than the bad one. Until then, older nightlies fail their update check.
4. Merge the fix, wait for `check` to pass on `main`, and set `NIGHTLY` to `on`.

Whoever installed the bad nightly gets the fix as an ordinary update.

### Replace the nightly key

1. Pause nightlies. If the key leaked, also delete `NIGHTLY_SIGNING_KEY` from the environment
   and delete the nightlies you do not trust.
2. Make a new signing key as in the setup. Replace `apps/desktop/nightly-key.pub` in a reviewed
   change, and once it is on `main`, replace the secret.
3. Set `NIGHTLY` to `on`.

Installed nightlies trust only the old key, so they cannot update to the new one. Each needs
one manual install of a new nightly, which keeps its data. Stable apps are not affected.

The Android signing key is replaced the same way, with its certificate file and four secrets.
Android then refuses the new app over the old one: Whaleshark Nightly must be uninstalled
first, which deletes its data.

## Change what a release holds

The release scripts require exactly the files in `scripts/release-manifest.ts`, in
that order. Installed apps read a later release more loosely, so a release can add
a file, or drop or reorder files that an app does not need:

- The desktop and Android apps check the signature, then that every line of
  `SHA256SUMS` is well formed and no file is listed twice. They take only the files
  they need, by exact name, and ignore the rest. Linux needs the AppImage, Windows
  needs the installer and `server-release.json`, Android needs the APK.
- File names are up to 128 ASCII letters, digits, dots, underscores and hyphens,
  and do not start with a dot or hyphen. `SHA256SUMS` is at most 4096 bytes.
- `server-release.json` may list more platforms. It keeps `linux-x64` and
  `linux-arm64` in today's form and is at most 4096 bytes.
- The Windows app's inventory may list more files and hold more fields. It keeps
  `Whaleshark.exe`, `resources/app.asar`, `resources/whaleshark-askpass.exe`,
  `resources/release-key.pub` and `resources/server-release.json`.

A release that breaks one of these rules cannot be installed from inside an older app.

## Verify a published release

On another computer download all eleven assets to an empty folder. Exclude the
source archives GitHub generates. Use the public key from a trusted checkout.
Never take a verification key from the download. Either run
`pnpm release:check <folder>` from that checkout or use OpenSSH and GNU coreutils.

For OpenSSH, create an allowed-signers file **outside** the download folder.
It must contain one line, `whaleshark-release ssh-ed25519 <base64>`, with
the base64 field from `apps/desktop/release-key.pub`. From the checkout run

```sh
awk '{print "whaleshark-release", $1, $2}' apps/desktop/release-key.pub > /path/to/allowed-signers
```

In the download folder run the following, using that file's absolute path.
Continue only if the signature verifies and every checksum passes.

```sh
ssh-keygen -Y verify -f /path/to/allowed-signers -I whaleshark-release \
  -n whaleshark-release -s SHA256SUMS.sig < SHA256SUMS &&
sha256sum --check SHA256SUMS
```

Finally, try remote installation from the released app on a test machine.
Confirm that the downloaded server archive matches the release version, CPU,
size and SHA-256 in the verified `server-release.json`. From the second release
that carries the release key, also update an Android phone from the version before
it with **Download and install**.
