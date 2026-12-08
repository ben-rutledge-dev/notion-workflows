// Weekly internal meeting and sprint retro pages, kept in the Standups
// database alongside the standups. For each kind of meeting the job:
//   - creates a clean page from the meeting's own template, early enough to
//     add notes to as things happen, and
//   - the evening before the meeting, adds a summary of the period it covers
//     after anything already written, then ticks "Summary added".
// Pages are found by title, so a meeting dragged to another day on the
// calendar is still found and filled the evening before its new date.
import type { Client } from "@notionhq/client";
import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints";
// Utils
import type { AIClient } from "utils/ai";
import { logger } from "utils/logger";
// Workflow
import { MAX_EXAMPLES_PER_POINT, MEETINGS, SECTIONS, STANDUP_TITLE_PREFIX, TEMPLATE_WAIT } from "./config";
import { ticketIds } from "./blockers";
import { askForJson, bulletList, loadPrompt } from "./gemini";
import { describeActivity, describePullRequests, foldTasks, MAX_LINE_LENGTH } from "./summarize";
import {
  appendToSection,
  createPageFromTemplate,
  findPagesByTitlePrefix,
  findTemplateId,
  headingLabel,
  isSummaryAdded,
  markSummaryAdded,
  pageDate,
  pageTitle,
  readSection,
  textWithTicketLinks,
  type LinkLookup,
  type NewItem,
  type TicketLink,
  type Section,
  type WaitOptions,
} from "./standupPage";
import { addDays, nextWorkingDay } from "./utils";
// Types
import type { createAzureDevOpsClient, Sprint } from "./azureDevOps";

export interface MeetingContext {
  notion: Client;
  dataSourceId: string;
  ai: AIClient;
  azureDevOps: ReturnType<typeof createAzureDevOpsClient>;
  dryRun: boolean;
}

interface Point {
  point: string;
  examples: string[];
}

const NO_WAIT: WaitOptions = { retries: 1, delayMs: 0 };
const RETRO_TITLE = /^Sprint (\d+) retro$/i;

const ddmm = (isoDate: string): string => {
  const [, month, day] = isoDate.split("-");
  return `${day}/${month}`;
};

const weekdayOf = (isoDate: string): number => new Date(`${isoDate}T12:00:00Z`).getUTCDay();

// The first date strictly after isoDate that falls on `weekday` (0 = Sunday).
const nextWeekdayAfter = (isoDate: string, weekday: number): string => {
  let date = addDays(isoDate, 1);
  while (weekdayOf(date) !== weekday) date = addDays(date, 1);
  return date;
};

const weeklyTitle = (isoDate: string): string => `${MEETINGS.weekly.titlePrefix} ${ddmm(isoDate)}`;
const retroTitle = (sprintNumber: number): string => `Sprint ${sprintNumber} retro`;

const findWeeklyPages = (ctx: MeetingContext, range = {}) =>
  findPagesByTitlePrefix(ctx.notion, ctx.dataSourceId, MEETINGS.weekly.titlePrefix, range);

const findRetroPages = async (ctx: MeetingContext, range = {}) =>
  (await findPagesByTitlePrefix(ctx.notion, ctx.dataSourceId, "Sprint", range)).filter((p) =>
    RETRO_TITLE.test(pageTitle(p).trim())
  );

// ---------------------------------------------------------------------------
// Creating clean pages
// ---------------------------------------------------------------------------

const createMeetingPage = async (
  ctx: MeetingContext,
  title: string,
  isoDate: string,
  templateNameIncludes: string
): Promise<PageObjectResponse | undefined> => {
  if (ctx.dryRun) {
    logger.info(`"${title}" would be created for ${isoDate}`);
    return undefined;
  }
  const templateId = await findTemplateId(ctx.notion, ctx.dataSourceId, templateNameIncludes);
  const page = await createPageFromTemplate(ctx.notion, ctx.dataSourceId, title, isoDate, templateId);
  logger.success(`Created clean page "${title}" for ${isoDate}: ${page.url}`);
  return page;
};

// Once the latest weekly meeting has happened, creates next week's page on
// the Tuesday after. Returns the page if one was created.
export const ensureWeeklyPage = async (
  ctx: MeetingContext,
  today: string
): Promise<PageObjectResponse | undefined> => {
  const pages = await findWeeklyPages(ctx);
  const latest = pages.map(pageDate).filter((d): d is string => Boolean(d)).sort().at(-1);
  if (latest && latest > today) return undefined;
  const date = nextWeekdayAfter(today, MEETINGS.weekly.weekday);
  return createMeetingPage(ctx, weeklyTitle(date), date, MEETINGS.weekly.templateNameIncludes);
};

// Creates the current sprint's retro page, on the first Wednesday after the
// sprint ends, unless a page with that title already exists on any date.
export const ensureRetroPage = async (
  ctx: MeetingContext,
  today: string,
  sprints: Sprint[]
): Promise<PageObjectResponse | undefined> => {
  const current = sprints.find((s) => s.number !== null && s.start <= today && today <= s.finish);
  if (!current || current.number === null) {
    logger.skip("No current sprint found, so no retro page to create");
    return undefined;
  }
  const title = retroTitle(current.number);
  const existing = await findRetroPages(ctx);
  if (existing.some((p) => pageTitle(p).trim().toLowerCase() === title.toLowerCase())) return undefined;
  const date = nextWeekdayAfter(current.finish, MEETINGS.retro.weekday);
  return createMeetingPage(ctx, title, date, MEETINGS.retro.templateNameIncludes);
};

// ---------------------------------------------------------------------------
// Gathering the period's notes and activity
// ---------------------------------------------------------------------------

interface PeriodMaterial {
  standups: string;
  activity: string;
  pullRequests: string;
  titles: Map<number, string>;
  prLinks: Map<number, TicketLink>;
}

// Everything on the standup pages for the period, plus Azure DevOps activity.
// A standup page holds the previous day's work, so pages up to the working
// day after `to` are included.
const gatherPeriod = async (ctx: MeetingContext, from: string, to: string): Promise<PeriodMaterial> => {
  const pages = await findPagesByTitlePrefix(ctx.notion, ctx.dataSourceId, STANDUP_TITLE_PREFIX, {
    onOrAfter: from,
    onOrBefore: nextWorkingDay(to),
  });

  const standups: string[] = [];
  for (const page of pages) {
    const parts: string[] = [];
    for (const heading of [SECTIONS.done, SECTIONS.todo, SECTIONS.blockers]) {
      const section = await readSection(ctx.notion, page.id, heading, NO_WAIT);
      const lines = section?.lines.map((l) => (l.checked === null ? `- ${l.text}` : `- [${l.checked ? "x" : " "}] ${l.text}`));
      if (lines && lines.length > 0) parts.push(`  ${headingLabel(heading)}:\n${lines.map((l) => `    ${l}`).join("\n")}`);
    }
    if (parts.length > 0) standups.push(`${pageTitle(page)} (${pageDate(page)}):\n${parts.join("\n")}`);
  }

  const { activity, pullRequests } = await foldTasks(
    ctx.azureDevOps,
    await ctx.azureDevOps.getActivity(from, to),
    await ctx.azureDevOps.getPullRequestActivity(from, to)
  );
  const titles = new Map(activity.map((a): [number, string] => [a.id, a.title]));
  logger.info(
    `Gathered ${pages.length} standup page(s), ${activity.length} work item(s) and ${pullRequests.length} pull request(s) from ${from} to ${to}`
  );
  return {
    standups: standups.length > 0 ? standups.join("\n\n") : "(none)",
    activity: describeActivity(activity, pullRequests),
    pullRequests: describePullRequests(pullRequests),
    titles,
    prLinks: new Map(pullRequests.map((pr) => [pr.id, { title: pr.title, url: pr.url }])),
  };
};

// ---------------------------------------------------------------------------
// Turning the AI's points into page items
// ---------------------------------------------------------------------------

const parsePoints = (reply: Record<string, unknown>, key: string): Point[] => {
  const raw = reply[key];
  if (!Array.isArray(raw)) {
    throw new Error(`AI response has no "${key}" array: ${JSON.stringify(reply).slice(0, 300)}`);
  }
  const tidy = (text: unknown): string =>
    typeof text === "string" ? text.replace(/^[-•*]\s*/, "").replace(/\s+/g, " ").trim().slice(0, MAX_LINE_LENGTH) : "";
  return raw
    .map((entry) => ({
      point: tidy((entry as { point?: unknown })?.point),
      examples: (Array.isArray((entry as { examples?: unknown })?.examples) ? (entry as { examples: unknown[] }).examples : [])
        .map(tidy)
        .filter(Boolean)
        .slice(0, MAX_EXAMPLES_PER_POINT),
    }))
    .filter((p) => p.point);
};

// Bullets with their examples nested underneath, ticket and pull request
// numbers linked as "#1234 Title". Ticket titles not already known are
// looked up.
const toItems = async (ctx: MeetingContext, points: Point[], material: PeriodMaterial): Promise<NewItem[]> => {
  const { titles, prLinks } = material;
  const missing = points
    .flatMap((p) => [p.point, ...p.examples])
    .flatMap(ticketIds)
    .filter((id) => !titles.has(id));
  if (missing.length > 0) {
    for (const [id, title] of await ctx.azureDevOps.getTitles(missing)) titles.set(id, title);
  }
  const linkFor: LinkLookup = (id, kind) => {
    if (kind === "pullRequest") return prLinks.get(id);
    return titles.has(id) ? { title: titles.get(id), url: ctx.azureDevOps.workItemUrl(id) } : undefined;
  };
  const linked = (text: string) => textWithTicketLinks(text, linkFor);
  return points.map((p) => ({
    type: "bulleted_list_item",
    richText: linked(p.point),
    children: p.examples.map((example): NewItem => ({ type: "bulleted_list_item", richText: linked(example) })),
  }));
};

const logItems = (heading: string, items: NewItem[]): void => {
  const show = (item: NewItem) =>
    item.richText.map((t) => (t.text.link ? `[${t.text.content}]` : t.text.content)).join("");
  logger.info(`"${heading}": ${items.length} point(s) to add`);
  for (const item of items) {
    logger.info(`    - ${show(item)}`);
    for (const child of item.children ?? []) logger.info(`        - ${show(child)}`);
  }
};

const readRequiredSection = async (
  ctx: MeetingContext,
  page: PageObjectResponse,
  heading: string,
  wait: WaitOptions
): Promise<Section> => {
  const section = await readSection(ctx.notion, page.id, heading, wait);
  if (!section) {
    throw new Error(`"${pageTitle(page)}" has no heading containing "${heading}". Check its template in Notion.`);
  }
  return section;
};

// ---------------------------------------------------------------------------
// Filling meeting pages
// ---------------------------------------------------------------------------

// Issues since the previous weekly meeting, under the "Issues" heading.
const fillWeekly = async (ctx: MeetingContext, page: PageObjectResponse, today: string, wait: WaitOptions) => {
  const meetingDate = pageDate(page)!;
  const issues = await readRequiredSection(ctx, page, MEETINGS.weekly.issuesHeading, wait);

  const previous = (await findWeeklyPages(ctx, { onOrBefore: addDays(meetingDate, -1) })).at(-1);
  const from = previous ? addDays(pageDate(previous)!, 1) : addDays(meetingDate, -7);
  logger.info(`Summarising issues for "${pageTitle(page)}" from ${from} to ${today}`);

  const material = await gatherPeriod(ctx, from, today);
  const prompt = await loadPrompt("weekly-prompt.md", {
    PULL_REQUESTS: material.pullRequests,
    EXISTING: bulletList(issues.lines.map((l) => l.text)),
    STANDUPS: material.standups,
    ACTIVITY: material.activity,
  });
  const items = await toItems(ctx, parsePoints(await askForJson(ctx.ai, prompt), "issues"), material);
  logItems(MEETINGS.weekly.issuesHeading, items);

  if (ctx.dryRun) return;
  await appendToSection(ctx.notion, issues, items);
  await markSummaryAdded(ctx.notion, page.id);
  logger.success(`Filled "${pageTitle(page)}"`);
};

// The sprint's highlights, problems and improvements, under the template's
// three headings.
const fillRetro = async (
  ctx: MeetingContext,
  page: PageObjectResponse,
  today: string,
  sprints: Sprint[],
  wait: WaitOptions
) => {
  // Sprint numbers repeat across the project's history (older sprints reuse
  // the same numbers), so use the latest one with this number that ended
  // before the retro.
  const number = Number(pageTitle(page).trim().match(RETRO_TITLE)![1]);
  const retroDate = pageDate(page)!;
  const sprint = sprints
    .filter((s) => s.number === number && s.finish < retroDate)
    .sort((a, b) => a.finish.localeCompare(b.finish))
    .at(-1);
  if (!sprint) throw new Error(`No sprint ${number} ending before ${retroDate} found in Azure DevOps for "${pageTitle(page)}"`);

  const { headings } = MEETINGS.retro;
  const sections = {
    wentWell: await readRequiredSection(ctx, page, headings.wentWell, wait),
    didntGoWell: await readRequiredSection(ctx, page, headings.didntGoWell, NO_WAIT),
    improve: await readRequiredSection(ctx, page, headings.improve, NO_WAIT),
  };

  const to = sprint.finish < today ? sprint.finish : today;
  logger.info(`Summarising ${sprint.name} for "${pageTitle(page)}" from ${sprint.start} to ${to}`);
  const material = await gatherPeriod(ctx, sprint.start, to);

  const existing = Object.entries(sections).flatMap(([key, section]) =>
    section.lines.map((l) => `(${key}) ${l.text}`)
  );
  const prompt = await loadPrompt("retro-prompt.md", {
    PULL_REQUESTS: material.pullRequests,
    EXISTING: bulletList(existing),
    STANDUPS: material.standups,
    ACTIVITY: material.activity,
  });
  const reply = await askForJson(ctx.ai, prompt);

  const planned: Array<[keyof typeof sections, NewItem[]]> = [];
  const labels = { wentWell: "What went well", didntGoWell: "What didn't go well", improve: "What we can improve" };
  for (const key of Object.keys(sections) as Array<keyof typeof sections>) {
    const items = await toItems(ctx, parsePoints(reply, key), material);
    logItems(labels[key], items);
    planned.push([key, items]);
  }

  if (ctx.dryRun) return;
  for (const [key, items] of planned) await appendToSection(ctx.notion, sections[key], items);
  await markSummaryAdded(ctx.notion, page.id);
  logger.success(`Filled "${pageTitle(page)}"`);
};

// Fills every weekly meeting or retro page dated the next working day that
// hasn't had its summary added yet.
const fillDueMeetings = async (
  ctx: MeetingContext,
  today: string,
  sprints: Sprint[],
  justCreated: Set<string>
): Promise<Error[]> => {
  const tomorrow = nextWorkingDay(today);
  const range = { onOrAfter: tomorrow, onOrBefore: tomorrow };
  const due: Array<{ page: PageObjectResponse; kind: "weekly" | "retro" }> = [
    ...(await findWeeklyPages(ctx, range)).map((page) => ({ page, kind: "weekly" as const })),
    ...(await findRetroPages(ctx, range)).map((page) => ({ page, kind: "retro" as const })),
  ];

  const errors: Error[] = [];
  for (const { page, kind } of due) {
    if (isSummaryAdded(page)) {
      logger.skip(`"${pageTitle(page)}" already has its summary`);
      continue;
    }
    // A page created in this run gets its template applied asynchronously.
    const wait = justCreated.has(page.id) ? TEMPLATE_WAIT : NO_WAIT;
    try {
      if (kind === "weekly") await fillWeekly(ctx, page, today, wait);
      else await fillRetro(ctx, page, today, sprints, wait);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error(`Couldn't fill "${pageTitle(page)}"`, error);
      errors.push(error);
    }
  }
  return errors;
};

// Creates any clean meeting pages that are due, then fills meetings
// happening on the next working day. Each step runs even if another fails,
// and the errors are returned for the run to report.
export const runMeetings = async (ctx: MeetingContext, today: string): Promise<Error[]> => {
  const errors: Error[] = [];
  const justCreated = new Set<string>();
  const attempt = async (label: string, step: () => Promise<void>) => {
    try {
      await step();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error(label, error);
      errors.push(error);
    }
  };

  let sprints: Sprint[] = [];
  await attempt("Couldn't read sprint dates from Azure DevOps", async () => {
    sprints = await ctx.azureDevOps.getSprints();
  });
  await attempt("Couldn't create the weekly meeting page", async () => {
    const page = await ensureWeeklyPage(ctx, today);
    if (page) justCreated.add(page.id);
  });
  if (sprints.length > 0) {
    await attempt("Couldn't create the retro page", async () => {
      const page = await ensureRetroPage(ctx, today, sprints);
      if (page) justCreated.add(page.id);
    });
  }
  errors.push(...(await fillDueMeetings(ctx, today, sprints, justCreated)));
  return errors;
};
