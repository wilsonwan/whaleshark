export const mebibyte = 1024 * 1024;

/** The largest image a message carries. */
export const maxImageBytes = 5 * mebibyte;
/** The largest recording a message carries: the limit of an image. */
export const maxAudioBytes = maxImageBytes;
/** The largest file a message carries. */
export const maxFileBytes = 20 * mebibyte;
export const maxMessageAttachments = 10;
/** The most bytes of every attachment on one message together. */
export const maxMessageAttachmentBytes = 50 * mebibyte;
