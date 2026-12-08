// Reads the PAT owner's Azure DevOps activity. This module is strictly
// read-only: every request is a GET, apart from WIQL queries, which are
// POSTs that only run a search. The PAT should also be scoped to Work Items
// (Read) so Azure DevOps itself rejects any write.
import { logger } from "utils/logger";
import {
  BLOCKED_STATE,
  BLOCKED_TAG,
  FINISHED_STATES,
  MAX_FIELD_TEXT,
  RECENT_COMMENTS_PER_ITEM,
  TRACKED_FIELDS,
} from "./config";
import { addDays, htmlToText, toLocalIsoDate } from "./utils";

export interface StateChange {
  from: string | null;
  to: string;
  // Set when the change happened on a task and was folded into its story.
  via?: string;
}

// The user story (or bug) a task or other sub-item belongs to.
export interface ParentStory {
  id: number;
  title: string;
  state: string;
  type: string;
}

// Work items reported under their own number. Anything else that sits under
// one of these, such as a task, is reported against that parent instead.
const REPORTED_TYPES = new Set(["User Story", "Bug"]);

export interface WorkItemActivity {
  id: number;
  title: string;
  type: string;
  state: string;
  stateChanges: StateChange[];
  comments: string[];
  // Reassignments and tracked field changes, such as "reassigned: me -> Sam".
  otherChanges: string[];
}

// A pull request you created, with what happened to it in the period.
export interface PullRequestActivity {
  id: number;
  title: string;
  repository: string;
  url: string;
  isDraft: boolean;
  opened: boolean;
  merged: boolean;
  abandoned: boolean;
  workItemIds: number[];
}

// A sprint (iteration) and its dates, from the project's default team.
export interface Sprint {
  name: string;
  number: number | null;
  start: string;
  finish: string;
}

// A ticket's current status, with its latest comments from anyone.
export interface TicketStatus {
  id: number;
  title: string;
  type: string;
  state: string;
  tags: string[];
  blocked: boolean;
  recentComments: string[];
}

interface AzureDevOpsConfig {
  org: string;
  project: string;
  pat: string;
}

interface FieldChange {
  oldValue?: unknown;
  newValue?: unknown;
}

interface WorkItemUpdate {
  id: number;
  revisedBy?: { id?: string; displayName?: string };
  fields?: Record<string, FieldChange>;
}

interface Identity {
  id?: string;
  displayName?: string;
}

// Reassignments and tracked field changes in a day's updates, oldest first.
// A chain of reassignments collapses into one, and a field edited several
// times is shown once with its final value.
const describeOtherChanges = (updates: WorkItemUpdate[], myId: string): string[] => {
  const person = (who: unknown): string => {
    const identity = who as Identity | undefined;
    if (!identity?.displayName) return "nobody";
    return identity.id === myId ? "me" : identity.displayName;
  };

  const changes: string[] = [];
  const assignments = updates.map((u) => u.fields?.["System.AssignedTo"]).filter((a): a is FieldChange => Boolean(a));
  if (assignments.length > 0) {
    const from = person(assignments[0].oldValue);
    const to = person(assignments[assignments.length - 1].newValue);
    if (from !== to) changes.push(`reassigned: ${from} -> ${to}`);
  }

  for (const [field, { label, kind }] of Object.entries(TRACKED_FIELDS)) {
    const values = updates.map((u) => u.fields?.[field]?.newValue).filter((v) => v !== undefined && v !== null && v !== "");
    if (values.length === 0) continue;
    const last = values[values.length - 1];
    const text = kind === "text" ? htmlToText(String(last)).slice(0, MAX_FIELD_TEXT) : String(last);
    if (text) changes.push(`${label}: ${text}`);
  }
  return changes;
};

interface WorkItem {
  id: number;
  fields: Record<string, unknown>;
}

const API_VERSION = "7.1";
const MAX_IDS_PER_REQUEST = 200;
const UPDATES_PAGE_SIZE = 200;
const WIQL_PATH = "/_apis/wit/wiql";
const FIELDS = "System.Title,System.WorkItemType,System.State,System.Tags,System.Parent";
// Network errors and busy responses (429, 5xx) are retried after each of
// these delays, unless Azure DevOps says how long to wait.
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000];
const PR_PAGE_SIZE = 100;
// Pull requests are listed newest first. Paging stops once they were all
// created this many days before the period, since older ones are unlikely
// to have been merged in it.
const PR_LOOKBACK_DAYS = 60;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const parseTags = (value: unknown): string[] =>
  typeof value === "string"
    ? value.split(";").map((t) => t.trim()).filter(Boolean)
    : [];

const isFinished = (state: string): boolean =>
  FINISHED_STATES.some((s) => s.toLowerCase() === state.toLowerCase());

// Blocked by state or tag, and not finished: a closed task can keep its
// Blocked tag, but it isn't blocking anything.
const isBlocked = (state: string, tags: string[]): boolean =>
  !isFinished(state) &&
  (state.toLowerCase() === BLOCKED_STATE.toLowerCase() ||
    tags.some((t) => t.toLowerCase() === BLOCKED_TAG.toLowerCase()));

export const createAzureDevOpsClient = ({ org, project, pat }: AzureDevOpsConfig) => {
  const authorization = `Basic ${Buffer.from(`:${pat}`).toString("base64")}`;

  const request = async <T>(path: string, body?: unknown): Promise<T> => {
    const method = body === undefined ? "GET" : "POST";
    if (method === "POST" && !path.includes(WIQL_PATH)) {
      throw new Error(`Refusing to send a POST to ${path}: only WIQL queries may use POST`);
    }

    const send = () =>
      fetch(`https://dev.azure.com/${encodeURIComponent(org)}${path}`, {
        method,
        headers: {
          Authorization: authorization,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
      });

    let res: Response | undefined;
    for (let attempt = 0; ; attempt++) {
      const delay = RETRY_DELAYS_MS[attempt];
      try {
        res = await send();
      } catch (err) {
        if (delay === undefined) throw err;
        logger.alert(`Azure DevOps request failed (${err instanceof Error ? err.message : err}), retrying in ${delay / 1000}s`);
        await sleep(delay);
        continue;
      }
      const busy = res.status === 429 || res.status >= 500;
      if (!busy || delay === undefined) break;
      const retryAfter = Number(res.headers.get("Retry-After"));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : delay;
      logger.alert(`Azure DevOps returned ${res.status}, retrying in ${wait / 1000}s`);
      await sleep(wait);
    }

    // An invalid or expired PAT often gets a 203 or a redirect to a sign-in
    // page instead of a 401, so anything other than a 200 is a failure.
    if (res.status !== 200) {
      const likelyAuth = res.status === 203 || res.status === 401 || (res.status >= 300 && res.status < 400);
      const hint = likelyAuth ? " (the PAT is probably invalid, expired or missing the Work Items: Read scope)" : "";
      const detail = (await res.text()).slice(0, 300);
      throw new Error(`Azure DevOps ${method} ${path} returned ${res.status}${hint}: ${detail}`);
    }
    return (await res.json()) as T;
  };

  const getMyId = async (): Promise<string> => {
    const data = await request<{ authenticatedUser?: { id?: string } }>("/_apis/connectionData");
    const id = data.authenticatedUser?.id;
    if (!id) throw new Error("Azure DevOps connectionData did not return the PAT owner's ID");
    return id;
  };

  const queryIds = async (where: string): Promise<number[]> => {
    const data = await request<{ workItems?: Array<{ id: number }> }>(
      `/${encodeURIComponent(project)}${WIQL_PATH}?api-version=${API_VERSION}`,
      { query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND ${where}` }
    );
    return (data.workItems ?? []).map((w) => w.id);
  };

  const getWorkItems = async (ids: number[]): Promise<Map<number, WorkItem>> => {
    const items = new Map<number, WorkItem>();
    for (let i = 0; i < ids.length; i += MAX_IDS_PER_REQUEST) {
      const chunk = ids.slice(i, i + MAX_IDS_PER_REQUEST);
      const data = await request<{ value: Array<WorkItem | null> }>(
        `/_apis/wit/workitems?ids=${chunk.join(",")}&fields=${FIELDS}&errorPolicy=omit&api-version=${API_VERSION}`
      );
      for (const item of data.value) if (item) items.set(item.id, item);
    }
    return items;
  };

  const getUpdates = async (id: number): Promise<WorkItemUpdate[]> => {
    const updates: WorkItemUpdate[] = [];
    for (let skip = 0; ; skip += UPDATES_PAGE_SIZE) {
      const data = await request<{ value?: WorkItemUpdate[] }>(
        `/_apis/wit/workItems/${id}/updates?$top=${UPDATES_PAGE_SIZE}&$skip=${skip}&api-version=${API_VERSION}`
      );
      const page = data.value ?? [];
      updates.push(...page);
      if (page.length < UPDATES_PAGE_SIZE) return updates;
    }
  };

  // Work items where I changed the state or commented between fromDate and
  // toDate, inclusive. Items with no such activity are left out.
  const getActivity = async (fromDate: string, toDate = fromDate): Promise<WorkItemActivity[]> => {
    const myId = await getMyId();
    // Changed since the day before (slack for Azure DevOps' own timezone
    // handling) and changed by me at some point. Exact filtering is below.
    const ids = await queryIds(
      `[System.ChangedDate] >= '${addDays(fromDate, -1)}' AND EVER [System.ChangedBy] = @Me`
    );
    logger.info(`Azure DevOps returned ${ids.length} candidate work item(s)`);
    const items = await getWorkItems(ids);

    const activity: WorkItemActivity[] = [];
    let skipped = 0;
    for (const id of ids) {
      const item = items.get(id);
      if (!item) continue;

      // An update's own revisedDate is when it was superseded, not when it
      // happened, so the change time comes from System.ChangedDate.
      const mine = (await getUpdates(id)).filter((u) => {
        const changedAt = u.fields?.["System.ChangedDate"]?.newValue;
        if (u.revisedBy?.id !== myId || typeof changedAt !== "string") return false;
        const day = toLocalIsoDate(new Date(changedAt));
        return day >= fromDate && day <= toDate;
      });

      const stateChanges: StateChange[] = [];
      const comments: string[] = [];
      for (const u of mine) {
        const state = u.fields?.["System.State"];
        if (typeof state?.newValue === "string") {
          stateChanges.push({
            from: typeof state.oldValue === "string" ? state.oldValue : null,
            to: state.newValue,
          });
        }
        const history = u.fields?.["System.History"]?.newValue;
        if (typeof history === "string") {
          const text = htmlToText(history);
          if (text) comments.push(text);
        }
      }

      const otherChanges = describeOtherChanges(mine, myId);
      if (stateChanges.length === 0 && comments.length === 0 && otherChanges.length === 0) {
        skipped++;
        continue;
      }
      activity.push({
        id,
        title: String(item.fields["System.Title"] ?? ""),
        type: String(item.fields["System.WorkItemType"] ?? ""),
        state: String(item.fields["System.State"] ?? ""),
        stateChanges,
        comments,
        otherChanges,
      });
    }

    const period = fromDate === toDate ? `on ${fromDate}` : `from ${fromDate} to ${toDate}`;
    logger.info(`${activity.length} work item(s) had work by you ${period}, ${skipped} had only housekeeping changes or none`);
    return activity;
  };

  // Current status and latest comments for each ticket. IDs that don't
  // exist or can't be read are left out.
  const getTicketStatuses = async (ids: number[]): Promise<Map<number, TicketStatus>> => {
    const statuses = new Map<number, TicketStatus>();
    const unique = [...new Set(ids)];
    if (unique.length === 0) return statuses;

    const items = await getWorkItems(unique);
    for (const id of unique) {
      const item = items.get(id);
      if (!item) continue;
      const state = String(item.fields["System.State"] ?? "");
      const tags = parseTags(item.fields["System.Tags"]);
      const recentComments = (await getUpdates(id))
        .flatMap((u) => {
          const history = u.fields?.["System.History"]?.newValue;
          if (typeof history !== "string") return [];
          const text = htmlToText(history);
          return text ? [`${u.revisedBy?.displayName ?? "Someone"}: ${text}`] : [];
        })
        .slice(-RECENT_COMMENTS_PER_ITEM);
      statuses.set(id, {
        id,
        title: String(item.fields["System.Title"] ?? ""),
        type: String(item.fields["System.WorkItemType"] ?? ""),
        state,
        tags,
        blocked: isBlocked(state, tags),
        recentComments,
      });
    }
    return statuses;
  };

  // Blocked tickets, by state or tag, that are assigned to me and in the
  // current sprint (as set for the project's default team). Items moved to
  // another sprint drop out.
  const getBlockedItems = async (): Promise<TicketStatus[]> => {
    const finished = FINISHED_STATES.map((s) => `'${s}'`).join(", ");
    const ids = await queryIds(
      `([System.State] = '${BLOCKED_STATE}' OR [System.Tags] CONTAINS '${BLOCKED_TAG}') ` +
        "AND [System.AssignedTo] = @Me " +
        "AND [System.IterationPath] = @CurrentIteration " +
        `AND [System.State] NOT IN (${finished})`
    );
    const statuses = await getTicketStatuses(ids);
    const items = [...statuses.values()].filter((s) => s.blocked);
    logger.info(`${items.length} of your work item(s) in the current sprint are blocked`);
    return items;
  };

  // For each of these IDs that isn't itself a user story or bug, the user
  // story or bug it sits under, if any. Stories and bugs aren't included,
  // so they keep their own numbers.
  const getParentStories = async (ids: number[]): Promise<Map<number, ParentStory>> => {
    const stories = new Map<number, ParentStory>();
    const items = await getWorkItems([...new Set(ids)]);
    const childParents = new Map<number, number>();
    for (const [id, item] of items) {
      const parent = item.fields["System.Parent"];
      const type = String(item.fields["System.WorkItemType"] ?? "");
      if (!REPORTED_TYPES.has(type) && typeof parent === "number") childParents.set(id, parent);
    }
    const parents = await getWorkItems([...new Set(childParents.values())]);
    for (const [childId, parentId] of childParents) {
      const parent = parents.get(parentId);
      const type = String(parent?.fields["System.WorkItemType"] ?? "");
      if (!parent || !REPORTED_TYPES.has(type)) continue;
      stories.set(childId, {
        id: parentId,
        title: String(parent.fields["System.Title"] ?? ""),
        state: String(parent.fields["System.State"] ?? ""),
        type,
      });
    }
    return stories;
  };

  // Titles for tickets mentioned in generated lines but not already fetched.
  const getTitles = async (ids: number[]): Promise<Map<number, string>> => {
    const items = await getWorkItems([...new Set(ids)]);
    return new Map([...items].map(([id, item]) => [id, String(item.fields["System.Title"] ?? "")]));
  };

  // The ticket's page in the Azure DevOps web app.
  const workItemUrl = (id: number): string =>
    `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_workitems/edit/${id}`;

  // Pull requests you created that were opened, merged or abandoned between
  // fromDate and toDate, inclusive, with the tickets each one is linked to.
  const getPullRequestActivity = async (fromDate: string, toDate = fromDate): Promise<PullRequestActivity[]> => {
    const myId = await getMyId();
    const inPeriod = (iso?: string | null): boolean => {
      if (!iso) return false;
      const day = toLocalIsoDate(new Date(iso));
      return day >= fromDate && day <= toDate;
    };
    const oldest = addDays(fromDate, -PR_LOOKBACK_DAYS);

    interface RawPullRequest {
      pullRequestId: number;
      title: string;
      status: string;
      isDraft?: boolean;
      creationDate: string;
      closedDate?: string | null;
      repository: { id: string; name: string };
    }
    const matching: RawPullRequest[] = [];
    for (let skip = 0; ; skip += PR_PAGE_SIZE) {
      const data = await request<{ value?: RawPullRequest[] }>(
        `/${encodeURIComponent(project)}/_apis/git/pullrequests?searchCriteria.creatorId=${myId}` +
          `&searchCriteria.status=all&$top=${PR_PAGE_SIZE}&$skip=${skip}&api-version=${API_VERSION}`
      );
      const page = data.value ?? [];
      matching.push(...page.filter((pr) => inPeriod(pr.creationDate) || inPeriod(pr.closedDate)));
      const last = page.at(-1);
      if (page.length < PR_PAGE_SIZE || !last || last.creationDate.slice(0, 10) < oldest) break;
    }

    const activity: PullRequestActivity[] = [];
    for (const pr of matching) {
      const links = await request<{ value?: Array<{ id: string }> }>(
        `/${encodeURIComponent(project)}/_apis/git/repositories/${pr.repository.id}/pullRequests/${pr.pullRequestId}/workitems?api-version=${API_VERSION}`
      );
      const closedInPeriod = inPeriod(pr.closedDate);
      activity.push({
        id: pr.pullRequestId,
        title: pr.title,
        repository: pr.repository.name,
        url: pullRequestUrl(pr.repository.name, pr.pullRequestId),
        isDraft: Boolean(pr.isDraft),
        opened: inPeriod(pr.creationDate),
        merged: closedInPeriod && pr.status === "completed",
        abandoned: closedInPeriod && pr.status === "abandoned",
        workItemIds: (links.value ?? []).map((w) => Number(w.id)),
      });
    }
    const period = fromDate === toDate ? `on ${fromDate}` : `from ${fromDate} to ${toDate}`;
    logger.info(`${activity.length} of your pull request(s) were opened, merged or abandoned ${period}`);
    return activity;
  };

  const pullRequestUrl = (repository: string, id: number): string =>
    `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repository)}/pullrequest/${id}`;

  const getSprints = async (): Promise<Sprint[]> => {
    const data = await request<{
      value?: Array<{ name: string; attributes?: { startDate?: string | null; finishDate?: string | null } }>;
    }>(`/${encodeURIComponent(project)}/_apis/work/teamsettings/iterations?api-version=${API_VERSION}`);
    return (data.value ?? [])
      .filter((i) => i.attributes?.startDate && i.attributes?.finishDate)
      .map((i) => {
        const number = i.name.match(/Sprint\s+(\d+)/i);
        return {
          name: i.name,
          number: number ? Number(number[1]) : null,
          start: i.attributes!.startDate!.slice(0, 10),
          finish: i.attributes!.finishDate!.slice(0, 10),
        };
      });
  };

  return {
    getActivity,
    getBlockedItems,
    getParentStories,
    getPullRequestActivity,
    getSprints,
    getTicketStatuses,
    getTitles,
    workItemUrl,
  };
};
