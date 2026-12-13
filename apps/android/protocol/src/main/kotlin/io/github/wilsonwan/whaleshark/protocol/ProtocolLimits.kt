package io.github.wilsonwan.whaleshark.protocol

/**
 * The limits of the protocol package that this module enforces, each named as in the package, so
 * that a test compares every one with the exported value. Frame lengths and page sizes are in
 * bytes. Every other length is in Unicode code points.
 */
object ProtocolLimits {
    const val MAX_SETUP_TEXT_BYTES = 256 * 1024
    const val MAX_SETUP_OUTPUT_BYTES = 64 * 1024
    const val MAX_SETUP_LINK_LENGTH = 2048
    const val MAX_ACTIVE_SETUPS = 4
    const val MAX_ENDED_SETUPS = 8
    const val MAX_STREAM_CONTROL_BODY = 2048
    const val MAX_STREAM_DATA_BODY = 4 + 16384
    const val MAX_FRAME_LENGTH = 16 * 1024 * 1024
    const val MAX_FRAME_LENGTH_BEFORE_HELLO = 64 * 1024
    const val MAX_FEATURES = 256
    const val MAX_FEATURE_NAME_LENGTH = 64
    const val MAX_APP_TEXT_LENGTH = 100
    const val MAX_ENTITY_ID_LENGTH = 200
    const val MAX_EPOCH_LENGTH = 100
    const val MAX_MACHINE_NAME_LENGTH = 255
    const val MAX_PROJECT_NAME_LENGTH = 100
    const val MAX_PATH_LENGTH = 4096
    const val MAX_PROJECT_TRUST_LENGTH = 64
    const val MAX_MODE_ID_LENGTH = 64
    const val MAX_AGENT_ID_LENGTH = 64
    const val MAX_REQUEST_KIND_LENGTH = 64
    const val MAX_REQUEST_ID_LENGTH = 64
    const val MAX_FORGE_COMMENT_LENGTH = 65_503
    const val MAX_FORGE_LOG_BYTES = 1024 * 1024
    const val MAX_ITEM_ID_LENGTH = 100
    const val MAX_NOTICE_LENGTH = 4000
    const val MAX_TITLE_LENGTH = 100
    const val MAX_TITLE_INPUT_LENGTH = 1000
    const val MAX_SNOOZE_MS = 366L * 24 * 60 * 60 * 1000
    const val MAX_HOLD_REASON_LENGTH = 80
    const val MAX_REQUEST_TITLE_LENGTH = 200
    const val MAX_REQUEST_REASON_LENGTH = 4000
    const val MIN_CHOICES = 2
    const val MAX_CHOICES = 8
    const val MAX_CHOICE_ID_LENGTH = 64
    const val MAX_CHOICE_LABEL_LENGTH = 100
    const val MAX_TOOL_NAME_LENGTH = 200
    const val MAX_QUESTIONS = 8
    const val MAX_QUESTION_TEXT_LENGTH = 4000
    const val MAX_QUESTION_HEADER_LENGTH = 100
    const val MAX_OPTIONS = 16
    const val MAX_OPTION_LABEL_LENGTH = 200
    const val MAX_OPTION_DESCRIPTION_LENGTH = 4000
    const val MAX_WRITTEN_LENGTH = 10_000
    const val MAX_AGENTS = 64
    const val MAX_AGENT_TEXT_LENGTH = 1024
    const val MAX_OFFERED_MODES = 64
    const val MAX_MODELS = 100
    const val MAX_MODEL_ID_LENGTH = 100
    const val MAX_MODEL_NAME_LENGTH = 200
    const val MAX_MODEL_DESCRIPTION_LENGTH = 1000
    const val MAX_THINKING_LEVELS = 10
    const val MAX_THINKING_LEVEL_ID_LENGTH = 32
    const val MAX_THINKING_LEVEL_NAME_LENGTH = 100
    const val MAX_COMPACTION_ERROR_LENGTH = 4000
    const val MAX_QUEUE_ENTRY_ID_LENGTH = 64
    const val MAX_QUEUE_ENTRY_KIND_LENGTH = 64
    const val MAX_DATA_BYTES = 1024 * 1024
    const val MAX_UPLOAD_TRANSFER = 2_147_483_647
    const val MAX_ATTACHMENT_ID_LENGTH = 64
    const val MAX_ATTACHMENT_NAME_LENGTH = 255
    const val MAX_MESSAGE_ATTACHMENTS = 10
    const val MAX_IMAGE_BYTES = 5 * 1024 * 1024
    const val MAX_FILE_BYTES = 20 * 1024 * 1024
    const val MAX_MESSAGE_ATTACHMENT_BYTES = 50 * 1024 * 1024
    const val MAX_COMMANDS = 500
    const val MAX_COMMAND_NAME_LENGTH = 100
    const val MAX_COMMAND_HINT_LENGTH = 200
    const val MAX_COMMAND_DESCRIPTION_LENGTH = 1000
    const val MAX_FILES_ENTRIES_READ = 20_000
    const val MAX_FILES_LISTED = 5000
    const val MAX_FILES_LISTED_BYTES = 8 * 1024 * 1024
    const val MAX_FILE_PAGE_BYTES = 1024 * 1024
    const val MAX_FILE_VERSION_LENGTH = 200
    const val MAX_SEARCH_QUERY_LENGTH = 1000
    const val MAX_SEARCH_LINES = 2000
    const val MAX_SEARCH_LINES_PER_FILE = 100
    const val MAX_SEARCH_FILES = 500
    const val MAX_SEARCH_BYTES = 8 * 1024 * 1024
    const val MAX_SEARCH_LINE_LENGTH = 400
    const val SEARCH_CONTEXT_BEFORE = 100
    const val MAX_FIND_QUERY_LENGTH = 200
    const val MAX_FIND_PATHS = 50
    const val MAX_MESSAGE_LENGTH = 100_000
    const val MAX_PAGE_HTML_BYTES = 4 * 1024 * 1024
    const val MAX_PAGE_TITLE_LENGTH = 120
    const val MAX_PAGES_PER_SESSION = 50
}
