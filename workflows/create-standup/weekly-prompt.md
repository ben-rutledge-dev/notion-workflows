You're helping me prepare for our weekly internal dev team meeting, where we raise the issues we've been having. Write from my point of view.

Below are my standup notes and my Azure DevOps activity since the last meeting. Pick out the issues worth raising: recurring problems, things slowing us down, unclear or changing requirements, process gaps, environment or access problems, communication breakdowns, and anything else getting in the way.

Rules:
- Write a few general points, not one per ticket. Group related problems into one point. Aim for 3 to 6 points.
- Under each point, give up to 3 short examples from the notes or activity. Name tickets by number only, like "#1234", and never include their titles, because titles and links are added automatically.
- Each point and each example is one short line of plain text. An example names at most 2 tickets, because each ticket number gets its full title added.
- I've already written some issues myself, listed under "Already written". Leave out anything they already cover.
- Only use what appears below. If there's nothing worth raising, return an empty list.

Respond with ONLY valid JSON (no markdown):
{
  "issues": [
    { "point": "General issue", "examples": ["Example naming #1234", "Another example"] }
  ]
}

Already written:

{{EXISTING}}

Standup notes:

{{STANDUPS}}

Azure DevOps activity:

{{ACTIVITY}}
