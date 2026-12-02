// Dates are worked out in this timezone, both for "today's" Azure DevOps
// activity and for the standup page's Date property.
export const TIME_ZONE = "Europe/London";

// The page sections, matched case-insensitively as part of any heading, so
// "Blocker" matches "Blockers/issues".
export const SECTIONS = {
  done: "What have I done",
  todo: "To-do",
  blockers: "Blocker",
} as const;

// Standup pages are titled "Standup DD/MM", and the standup template's name
// starts with this too. Other pages and templates in the database, such as
// meeting notes, are ignored.
export const STANDUP_TITLE_PREFIX = "Standup";

// Meeting pages in the same database. Each one's headings come from its own
// Notion template, found by name. The job creates a clean page early so
// notes can be added as things happen, then adds a summary the evening
// before the meeting, after anything already written. Pages are found by
// title, so a meeting can be moved to another day on the calendar.
export const MEETINGS = {
  // Weekly internal dev team meeting, on Tuesdays. Covers the time since the
  // previous one.
  weekly: {
    titlePrefix: "Internal meeting",
    templateNameIncludes: "internal meeting",
    weekday: 2,
    // The summary goes under this heading. Others, like Positives, are left
    // for you.
    issuesHeading: "Issues",
  },
  // Sprint retro, on the first Wednesday after the sprint ends, titled
  // "Sprint 16 retro". Covers the whole sprint.
  retro: {
    templateNameIncludes: "retro",
    weekday: 3,
    headings: {
      wentWell: "went well",
      didntGoWell: "go well",
      improve: "improve",
    },
  },
} as const;

// Examples shown under each meeting point.
export const MAX_EXAMPLES_PER_POINT = 3;

// Checkbox property on the Standups database. The job ticks it once a page
// is filled and skips pages where it's already ticked, so re-runs (local or
// on GitHub) never add things twice. Untick it to fill a page again.
export const SUMMARY_ADDED_PROPERTY = "Summary added";

export const AI_MODEL = "gemini-2.5-flash";

// A work item counts as blocked if it's in this state or has this tag.
// Only your own items in the current sprint count, and finished items are
// ignored even if they still carry the tag.
export const BLOCKED_STATE = "Blocked";
export const BLOCKED_TAG = "Blocked";
export const FINISHED_STATES = ["Closed", "Done", "Removed"];
// How many of a ticket's latest comments are shown to the AI.
export const RECENT_COMMENTS_PER_ITEM = 3;

// The nightly run is due at this hour, London time. GitHub often starts
// scheduled runs many hours late, or drops them, so a scheduled run
// summarises the latest working day whose evening run is due, whenever it
// actually starts. A backup morning run catches dropped evening runs.
export const EVENING_RUN_HOUR = 21;

// Notion applies templates asynchronously after the page is created, so a
// new page's blocks are polled until the headings show up.
export const TEMPLATE_WAIT = { retries: 20, delayMs: 1500 };
