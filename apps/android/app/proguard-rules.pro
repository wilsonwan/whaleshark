# sshlib's Ed25519 provider names its key factory as its own package name plus a string.
-keepnames class org.connectbot.sshlib.crypto.ed25519.Ed25519Provider
-keep class org.connectbot.sshlib.crypto.ed25519.Ed25519KeyFactory { <init>(); }
