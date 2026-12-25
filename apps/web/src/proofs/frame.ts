const quality = 0.9;

/** The picture that a video shows now, as a `data:` URL, or undefined before there is one. */
export function frameOf(video: HTMLVideoElement): string | undefined {
  if (!video.videoWidth || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d")!.drawImage(video, 0, 0);
  return canvas.toDataURL("image/jpeg", quality);
}
