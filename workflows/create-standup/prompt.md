Summarise this Azure DevOps activity into short standup bullet points. Everything below is work I did myself, so write it from my point of view.

A lot of my work is triaging bugs: investigating them, setting the bug type (my diagnosis, such as "Acceptance criteria incomplete", "No fault found", "Duplicate" or "Code fix frontend"), then reassigning them to whoever should act next. That's real work, so report it. Group bugs triaged the same way into one bullet, for example "Investigated #1 and #2, acceptance criteria incomplete, passed to Lloyd". Writing dev notes or repro steps counts too; say briefly what they covered. Don't mention logged hours or sprint moves on their own.

Write one bullet per piece of work. Everything that happened to a ticket that day, including its state changes, comments and pull requests, belongs in the same bullet, not split across several. Combine closely related tickets into one bullet too, for example several tickets checked on QA and waiting for a UAT deploy, or one pull request covering several tickets.

Rules:
- Tickets are user stories and bugs. Work on tasks and other sub-items is already shown under their user story or bug, marked "on its task", so name the user story or bug, never the task. Always name bugs by their own number.
- Aim for no more than 8 bullets, even on a busy day. Group triaged bugs by outcome and by who they went to, rather than one bullet each.
- Each bullet is one short line of plain text. Refer to tickets by number only, like "#1234", and pull requests by number only, like "!1234". Never include their titles, because titles and links are added automatically after each number.
- Mention every pull request listed below, in the bullet for the work it belongs to. Say whether it was opened or merged, as shown. Name at most 2 tickets per pull request, since its title usually says what it covers.
- When a pull request was opened for a ticket, say the pull request was opened and don't also say work was started on that ticket or that it was moved to Active. Opening the pull request already implies that.
- When a pull request was merged and its ticket moved on, such as to Ready for Test, cover both in one bullet.
- Be concise, because this is read out loud in a standup.
- Only mention work that appears in the activity below.
- I've already written some lines myself, listed under "Already written". Leave out anything they already cover, even if worded differently. If they cover everything, return an empty list.

Respond with ONLY valid JSON (no markdown):
{
  "bullets": ["first bullet", "second bullet"]
}

Already written:

{{EXISTING}}

All pull requests (they also appear under their tickets below):

{{PULL_REQUESTS}}

Ticket activity:

{{ACTIVITY}}
