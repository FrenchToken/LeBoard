# Ticket boards across projects

## Read more repositories

Keep `github.repository`, `github.owner` and `github.project` as they are.
Add an optional `github.repositories` array with extra `owner/repository` names.
The list accepts up to ten extra repositories. Names must be distinct, ignoring case, including the first repository.
This keeps short references such as `engine#1` unique in the artifact catalogue.

Each repository has its own issue read, project read, retained snapshot and retry delay.
A failed repository keeps its last tickets and reports incomplete coverage. Other repositories continue to update.
Without a project, open issues use the first repository-list status and closed issues use its done status.
This does not add them to the first repository's project or rename any project status.

With several repositories, Tickets shows repository names and a repository filter.
The filter is shared by the repository list, each project board and All projects. Reloading keeps the choice.
Selecting a repository hides local tasks. With one repository, labels and controls keep their existing form.
Agent work declarations and ticket cards accept canonical IDs, issue URLs, `owner/repository#number` and unique `repository#number` references.
Bare issue numbers are not ticket identities.

Open **Tickets → All projects** at `/tickets?projet=tous`.
Choose **Projects** to see one lane per project, or **Status** to combine cards with the same exact status label.
Columns and List are available. Each card names its project and actual project status.

The repository remains the canonical issue list. One issue can have several independent project memberships.
The combined board shows one card per membership and reports both card count and distinct ticket count.
For example, the same issue can be Backlog in Platform and Done in Research. Both memberships remain visible.
Status labels retain their original spelling and case. GitHub open/closed state remains independent.

Issues without a recorded membership and local tasks have a separate lane.
Incomplete project coverage says **No known project** rather than claiming verified absence.
A membership whose project metadata is unavailable keeps its source project ID and recorded status.

## Move a ticket

Use the card's existing status menu to move that membership within its own project.
The request keeps the exact project ID, expected source status and canonical issue ID.
Other memberships are not changed. Unavailable projects remain read-only.
The combined board does not drag cards between projects. Single-project boards retain drag and drop.
Local tasks retain their own status menu.

## Filter and sort by agent

The combined board, each project board and the repository list share an exact-agent filter.
Options come only from active assignments in `/api/work`; ended assignments, GitHub assignees and shared threads do not qualify.
Agents with the same name are distinguished by their provider and native ID.

The agent filter and a work-state chip must match the same agent on the ticket.
Assignment counts do not multiply when an issue has several project cards.
Sorting supports source order, latest update, agent and agent state. Source columns keep their original order.
Agent state uses the existing work projection and urgency ranking. This view does not create activity evidence.

A data refresh retains the current agent and state filters. Reloading the page resets those filters.
If the first work read fails, agent filters and sorting pause without removing tickets or inventing assignments.
A failed refresh retains the previous snapshot and displays its age.
Single-project, repository and combined display/sort choices use separate stored preferences.

The implementation starts in `src/lib/ticketBoard.ts` and `src/views/Tickets.tsx`.
`WorkAgents`, `WorkMini`, `MoveMenu`, native conversation actions and the work projection retain their existing responsibilities.
