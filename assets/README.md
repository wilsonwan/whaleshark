# App icon

`app-icon.png` is the one source picture: square, opaque, with no rounded corners, and at least
512 by 512 pixels. To replace the icon, overwrite it and run:

```sh
node scripts/app-icons.ts
```

The script needs [ImageMagick](https://imagemagick.org) 7 (`magick`) with WebP support. Commit the
picture together with the files the script writes:

| File                                                                    | Used for                                                                                                        |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/assets/icon.png`                                          | Linux and Windows apps, installer, notifications and the About page. The packager makes the Windows sizes of it |
| `apps/web/src/favicon.png`                                              | The browser tab                                                                                                 |
| `apps/android/app/src/main/res/drawable-nodpi/ic_launcher_picture.webp` | The Android launcher                                                                                            |

Android cuts the launcher picture to a circle or another shape. If a new picture loses something
at the edge, make `android.picture` in `scripts/app-icons-make.ts` smaller. The script fills the
space around the picture by repeating its outermost pixels.

`apps/android/app/src/main/res/drawable/ic_whale_shark.xml` is drawn by hand and does not come from
the picture. Android shows it in a single colour, for themed icons and notifications.
