export const mebibyte = 1024 * 1024;
export const maxImageBytes = 10 * mebibyte;
export const maxAudioBytes = 5 * mebibyte;
export const maxFileBytes = 50 * mebibyte;
export const maxMessageAttachments = 100;
export const maxMessageAttachmentBytes = 100 * mebibyte;

export const legacyAttachmentLimits = {
  count: 10,
  fileBytes: 20 * mebibyte,
  imageBytes: 5 * mebibyte,
  messageBytes: 50 * mebibyte,
};

export const largeAttachmentLimits = {
  count: maxMessageAttachments,
  fileBytes: maxFileBytes,
  imageBytes: maxImageBytes,
  messageBytes: maxMessageAttachmentBytes,
};

export function attachmentLimits(features: readonly string[] = []) {
  return features.includes("large-attachments") ? largeAttachmentLimits : legacyAttachmentLimits;
}

export function uploadLimit(
  params: { audio?: boolean; asFile?: boolean },
  features?: readonly string[],
) {
  if (params.audio) return maxAudioBytes;
  return (params.asFile ? legacyAttachmentLimits : attachmentLimits(features)).fileBytes;
}
