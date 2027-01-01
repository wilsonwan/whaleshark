/** The title under which GitHub Copilot CLI looks for tools that it has not loaded yet. */
export const toolSearchTitle = "tool_search_tool";

const wordsOfTools = new Map([
  [toolSearchTitle, "Getting ready"],
  ["find_tools", "Getting ready"],

  ["show_message", "Showing you a message"],
  ["keep_working", "Waiting for something it started"],
  ["ask_for_secret", "Asking you for a secret"],
  ["show_page", "Making a visual"],
  ["check_page", "Looking at its visual"],
  ["read_page", "Looking at its visual"],
  ["show_proof", "Showing finished work"],
  ["browser_open", "Opening a page in the browser"],
  ["browser_screenshot", "Taking a picture of the browser page"],

  ["device_install_tools", "Installing the Android tools"],
  ["device_offer_build", "Offering you a build"],

  ["mission_read", "Reading the project"],
  ["mission_file", "Looking at the project’s files"],
  ["mission_tell", "Telling the coordinator"],
  ["mission_message", "Writing to another project"],
  ["mission_close", "Finishing up"],
  ["mission_start_session", "Starting a thread"],
  ["mission_follow_up", "Writing to a thread"],
  ["mission_part", "Planning"],
  ["mission_suggest", "Suggesting threads"],
  ["mission_resolve", "Resolving threads"],
  ["mission_decide", "Writing down a decision"],
  ["mission_remember", "Writing down what to remember"],
  ["mission_reports", "Choosing when to hear from threads"],
  ["mission_rules", "Changing the project’s rules"],
  ["mission_ask", "Asking you something"],
  ["mission_folder", "Asking to use a folder for one thread"],
  ["mission_reached", "Checking the goal"],

  ["agent_list", "Looking at the agents"],
  ["computer_list", "Looking at your computers"],
  ["project_list", "Looking at your projects"],
  ["worktree_list", "Looking at the worktrees"],
  ["session_start", "Starting a session"],
  ["session_send", "Writing to a session"],
  ["session_answer", "Answering a session"],
  ["session_wait", "Waiting for other sessions"],
  ["session_stop", "Stopping a session"],
  ["session_update", "Organising a session"],
  ["session_set_model", "Changing the model of a session"],
  ["session_propose_move", "Suggesting another computer"],
  ["session_move_to_worktree", "Moving its work to a worktree"],
  ["subagent_start", "Starting a subagent"],
  ["subagent_stop", "Stopping a subagent"],
  ["schedule_list", "Looking at the automations"],
  ["schedule_run_now", "Running an automation"],
  ["settings_read", "Reading the settings"],
  ["settings_update", "Changing the settings"],
  ["mcp_add_server", "Adding a local MCP server"],

  ["pull_request_list", "Reading the pull requests"],
  ["pull_request_read", "Reading a pull request"],
  ["pull_request_diff", "Reading a pull request"],
  ["pull_request_create", "Opening a pull request"],
  ["pull_request_review", "Reviewing a pull request"],
  ["pull_request_merge", "Merging a pull request"],
  ["pull_request_watch", "Watching a pull request"],
  ["issue_list", "Reading the issues"],
  ["issue_read", "Reading an issue"],
  ["issue_create", "Opening an issue"],
  ["issue_comment", "Commenting on an issue"],
  ["ci_logs", "Reading the checks"],
  ["ci_rerun", "Running the checks again"],
]);

const wordsOfFamilies = [
  ["browser_", "Using the browser"],
  ["terminal_", "Using a terminal"],
  ["device_", "Using a device"],
  ["desktop_", "Using a desktop"],
  ["record_", "Making a recording"],
  ["session_", "Looking at other sessions"],
  ["subagent_", "Working with its subagents"],
  ["schedule_", "Setting up an automation"],
  ["pull_request_", "Linking a pull request"],
  ["issue_", "Working on an issue"],
] as const;

/** The forms in which agents name a tool of our server, whose name may have a random ending. */
const ownName =
  /^(?:mcp__whaleshark(?:[0-9a-f]{20})?__|whaleshark(?:[0-9a-f]{20})?(?:\.|__?)|whaleshark[0-9a-f]{20}-)([a-z]+(?:_[a-z]+)*)$/u;

/** What an agent does with a tool of ours, or undefined for any other tool. */
export function toolWords(name: string): string | undefined {
  const tool = name === toolSearchTitle ? name : ownName.exec(name)?.[1];
  if (tool === undefined) return undefined;
  return (
    wordsOfTools.get(tool) ?? wordsOfFamilies.find(([beginning]) => tool.startsWith(beginning))?.[1]
  );
}
