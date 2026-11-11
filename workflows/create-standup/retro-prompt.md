You're helping me prepare for our sprint retrospective. Below are my standup notes, my pull requests and my Azure DevOps activity for the whole sprint.

Write general points about how the sprint went for the team and how we work, in three groups:
- "wentWell": what went well and is worth keeping.
- "didntGoWell": what didn't go well, such as recurring problems, delays, unclear requirements, process gaps, or communication breakdowns.
- "improve": concrete things we could try as a team next sprint to fix what didn't go well.

Rules:
- Tickets are user stories and bugs. Work on tasks and other sub-items is already shown under their user story or bug, marked "on its task", so name the user story or bug, never the task. Always name bugs by their own number.
- Keep points general and about the team or the process, not one per ticket. Group related things into one point. Aim for 2 to 5 points per group.
- Under each point, give up to 3 short examples from the notes or activity. Improvements may have no examples. Name tickets by number only, like "#1234", and pull requests by number only, like "!1234". Never include their titles, because titles and links are added automatically.
- Each point and each example is one short line of plain text. An example names at most 2 tickets, because each ticket number gets its full title added.
- Some points are already written under "Already written". Leave out anything they already cover.
- Only use what appears below.

Respond with ONLY valid JSON (no markdown):
{
  "wentWell": [{ "point": "General point", "examples": ["Example naming #1234"] }],
  "didntGoWell": [{ "point": "General point", "examples": ["Example naming #1234"] }],
  "improve": [{ "point": "Something to try", "examples": [] }]
}

Already written:

{{EXISTING}}

Standup notes:

{{STANDUPS}}

Pull requests:

{{PULL_REQUESTS}}

Azure DevOps activity:

{{ACTIVITY}}
