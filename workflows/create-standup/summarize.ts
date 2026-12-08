// Utils
import type { AIClient } from "utils/ai";
// Workflow
import { askForJson, bulletList, loadPrompt, stringList } from "./gemini";
// Types
import type { createAzureDevOpsClient, ParentStory, PullRequestActivity, WorkItemActivity } from "./azureDevOps";

// Notion rejects rich text longer than this in a single text object.
export const MAX_LINE_LENGTH = 2000;

const pullRequestEvents = (pr: PullRequestActivity): string =>
  [pr.opened ? "opened" : "", pr.merged ? "merged" : "", pr.abandoned ? "abandoned" : "", pr.isDraft ? "still a draft" : ""]
    .filter(Boolean)
    .join(", ");

// Each ticket's activity, with the pull requests for that ticket listed
// under it, so related work reads as one piece.
export const describeActivity = (
  activity: WorkItemActivity[],
  pullRequests: PullRequestActivity[] = []
): string =>
  activity.length === 0
    ? "(none)"
    : activity
        .map((item) => {
          const lines = [`#${item.id} [${item.type}] "${item.title}" (currently ${item.state})`];
          for (const change of item.stateChanges) {
            const via = change.via ? ` (on its ${change.via})` : "";
            lines.push(`  state changed: ${change.from ?? "(new)"} -> ${change.to}${via}`);
          }
          for (const comment of item.comments) {
            lines.push(`  comment added: ${comment}`);
          }
          for (const change of item.otherChanges ?? []) {
            lines.push(`  ${change}`);
          }
          for (const pr of pullRequests.filter((p) => p.workItemIds.includes(item.id))) {
            lines.push(`  pull request !${pr.id} ${pullRequestEvents(pr)}`);
          }
          return lines.join("\n");
        })
        .join("\n\n");

export const describePullRequests = (pullRequests: PullRequestActivity[]): string =>
  pullRequests.length === 0
    ? "(none)"
    : pullRequests
        .map((pr) => {
          const tickets = pr.workItemIds.length > 0 ? `; tickets ${pr.workItemIds.map((id) => `#${id}`).join(", ")}` : "";
          return `!${pr.id} "${pr.title}" (${pr.repository}): ${pullRequestEvents(pr)}${tickets}`;
        })
        .join("\n");

// Standups talk about user stories and bugs, not the tasks under them.
// Moves each task's (or other sub-item's) state changes and comments onto
// its parent story or bug, noting the task, and points pull requests linked
// to it at the parent instead. Stories, bugs and items without such a parent
// are left as they are.
export const foldTasksIntoStories = (
  activity: WorkItemActivity[],
  pullRequests: PullRequestActivity[],
  stories: Map<number, ParentStory>
): { activity: WorkItemActivity[]; pullRequests: PullRequestActivity[] } => {
  const byId = new Map<number, WorkItemActivity>();
  const entryFor = (id: number, fallback: () => WorkItemActivity): WorkItemActivity => {
    const existing = byId.get(id) ?? fallback();
    byId.set(id, existing);
    return existing;
  };

  for (const item of activity) {
    const story = stories.get(item.id);
    if (!story) {
      const entry = entryFor(item.id, () => ({ ...item, stateChanges: [], comments: [], otherChanges: [] }));
      Object.assign(entry, { title: item.title, type: item.type, state: item.state });
      entry.stateChanges.push(...item.stateChanges);
      entry.comments.push(...item.comments);
      entry.otherChanges.push(...(item.otherChanges ?? []));
      continue;
    }
    const entry = entryFor(story.id, () => ({
      id: story.id,
      title: story.title,
      type: story.type,
      state: story.state,
      stateChanges: [],
      comments: [],
      otherChanges: [],
    }));
    const via = `${item.type.toLowerCase()} "${item.title}"`;
    entry.stateChanges.push(...item.stateChanges.map((change) => ({ ...change, via })));
    entry.comments.push(...item.comments.map((comment) => `(on its ${via}) ${comment}`));
    entry.otherChanges.push(...(item.otherChanges ?? []).map((change) => `(on its ${via}) ${change}`));
  }

  return {
    activity: [...byId.values()],
    pullRequests: pullRequests.map((pr) => ({
      ...pr,
      workItemIds: [...new Set(pr.workItemIds.map((id) => stories.get(id)?.id ?? id))],
    })),
  };
};

// Fetches the stories for any tasks in the activity or pull requests, then
// folds the tasks into them.
export const foldTasks = async (
  azureDevOps: ReturnType<typeof createAzureDevOpsClient>,
  activity: WorkItemActivity[],
  pullRequests: PullRequestActivity[]
) => {
  const ids = [...activity.map((a) => a.id), ...pullRequests.flatMap((pr) => pr.workItemIds)];
  const stories = ids.length > 0 ? await azureDevOps.getParentStories(ids) : new Map<number, ParentStory>();
  return foldTasksIntoStories(activity, pullRequests, stories);
};

// Returns standup bullets for the activity, leaving out anything the
// already-written lines cover. Returns [] when there's nothing new.
export const summarizeActivity = async (
  ai: AIClient,
  activity: WorkItemActivity[],
  pullRequests: PullRequestActivity[],
  alreadyWritten: string[]
): Promise<string[]> => {
  if (activity.length === 0 && pullRequests.length === 0) return [];

  const prompt = await loadPrompt("prompt.md", {
    EXISTING: bulletList(alreadyWritten),
    ACTIVITY: describeActivity(activity, pullRequests),
    PULL_REQUESTS: describePullRequests(pullRequests),
  });
  return stringList(await askForJson(ai, prompt), "bullets", MAX_LINE_LENGTH);
};
