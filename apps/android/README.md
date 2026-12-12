# Check a Whaleshark APK

Download the APK and its `.sha256` file from the release. From that directory, run
`sha256sum --check whaleshark-android-0.0.1.apk.sha256`, replacing `0.0.1` with the release version.

To check who signed it, use `apksigner` from the Android SDK Build Tools.

```sh
apksigner verify --print-certs --min-sdk-version 34 whaleshark-android-0.0.1.apk
```

Install the APK only if the command succeeds, it reports exactly one signer, and
`Signer #1 certificate SHA-256 digest` matches the single line in
`apps/android/signing-certificate.txt` in this repository.
