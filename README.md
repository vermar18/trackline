# Trackline

Trackline is a shared workspace for tracking features, fixes, bugs, and other project actions. Its Node.js 24 backend uses Prisma Client and Prisma Migrate with MySQL 8.4. The same application serves the web interface and the API.

For integrations, open **API access** to create expiring, revocable keys with read-only or read/write access. Authenticate with `Authorization: Bearer` or `X-API-Key`. The API supports listing, creating, reading, and partially updating items, plus comments, work logs, and subtasks. See [API documentation](API.md) and [OpenAPI](public/openapi.json). Apply `npm run db:deploy` for migration `20261204000100_api_keys` before deploying this version. No extra AWS services are needed.

Creation supports every frontend item field, including `assignedTo`/`AssignedTo`, `attachments`, and `dueDate` aliases. Type, status, and priority accept case-insensitive dropdown values. Use `GET /api/options` for current field choices, projects, assignees, and image limits. Unknown fields or conflicting aliases return an explicit error rather than silently losing details.

Appearance automatically follows the system/browser light or dark preference until you use the sun/moon toggle in the header. Clicking it switches directly between light and dark; overrides are saved in the current browser. Both the sign-in screen and workspace support dark mode.

Use the header hamburger button to hide or show the sidebar on desktop and give the board more room. On mobile it opens the navigation overlay; choosing a page, clicking outside, or pressing Escape closes it.

Items open in a large centered review popup. Description and discussion appear side by side on desktop, with larger writing areas; the remaining fields are under **Item details**. Subtasks use the same review view, including their own comments and images. **Back to parent** restores the parent's unsaved fields and pending comment. On smaller screens the review panels stack vertically.

The review panel shows both child subtasks and the selected **Depends on** items, with their assignees, statuses, and completion counts. Click a dependency to review it in the same popup and return with your draft preserved. Dependencies remain links between sibling items; opening or editing one does not turn it into a child subtask.

Paste `https://`, `http://`, or `www.` links into descriptions and comments. Descriptions and comment drafts show a live clickable preview; posted comments keep their links clickable. Links open in a new tab. Text remains editable as plain text, and pasted HTML is displayed safely as text.

A resolution is required for **In review** and **Done**, including subtasks. Moving a board card to either status without a resolution opens the item editor so you can enter one before saving.

Board cards display due dates with **Overdue** and **Due today** labels. Cards in each status column show the earliest due dates first, followed by undated items. Use **All due dates** to filter overdue work, work due today, the next seven days, or items without a due date. Urgency filters exclude completed items and use your browser's local date.

In review cards also show **Review due since** with the date and number of calendar days waiting for review. This comes from the latest recorded transition into In review; comments and other edits do not reset it. Items created/imported in review use their creation date when no transition is recorded. Returning an item to review starts a new count.

Items and subtasks automatically appear in **Archive** after seven full days in **Done**. They leave Board, All work, and overview totals, while all descriptions, attachments, discussion, and history remain available. The Archive sidebar view supports search and project/assignee filters and shows completion dates. Open an archived item and change its status to reopen it; marking it Done again starts a new seven-day period. Comments and other edits do not restart the completion clock.

Archive eligibility is evaluated by the backend whenever items load, including regular workspace refreshes, so Amplify does not need a scheduler, Lambda, or API Gateway. Apply `npm run db:deploy` before deploying this version. Migration `20261203000100_completion_archive` adds completion timestamps and recovers the last recorded Done transition for existing completed items, falling back to their last update when transition history is unavailable.

Open a saved item and use **Subtasks → Add subtask** to split work across assignees. Each subtask has its own status, priority, due date, description, resolution, and activity history. Click a subtask inside its parent to edit it. Subtasks also appear in All work and on the board, labelled with their parent reference; parents show completion counts.

Use **Depends on** to link subtasks inside the same parent. Unfinished dependencies appear as “Waiting on” references. Self-dependencies and cycles are rejected. Dependencies provide visibility; statuses and parent completion remain under the team's control. Assignee selects an existing workspace member.

Existing installations must apply `npm run db:deploy` before deploying the subtask-enabled app. Migration `20261124000100_subtasks` adds the parent link, team label, and dependency table while preserving existing tickets.

## Prepare MySQL and create the super admin

Create a dedicated empty MySQL schema, such as `trackline`, on your existing AWS database or another MySQL server. A fresh Trackline schema has no sample tickets. Give the migration account permission to create and change tables in that schema. Use a restricted account with SELECT, INSERT, UPDATE and DELETE on the Trackline tables for the running app.

Use a connection URL in this format:

```text
mysql://USER:PASSWORD@HOST:3306/trackline
```

URL-encode special characters in the username or password. For a remote database use TLS. For Prisma migrations, append `?sslaccept=strict&sslcert=URL_ENCODED_CA_FILE_PATH` when a CA file is required, using an absolute path on the machine running the migration. For the Trackline runtime, an RDS endpoint uses the RDS CA bundle automatically. Other hosts use the system trust store or a custom CA supplied in `DATABASE_SSL_CA`.

To avoid manually encoding a password, use a valid URL with a placeholder password and set the actual, unencoded password separately in the ignored `.env` file:

```dotenv
DATABASE_URL='mysql://USER:placeholder@HOST:3306/trackline'
DATABASE_PASSWORD='your actual password here'
```

`DATABASE_PASSWORD` overrides the URL password and is encoded automatically for both the application and Prisma migrations. Keep its exact characters, including any literal backslashes, percent signs or spaces; do not URL-encode this separate value. Quote `.env` values so `#` is not interpreted as a comment. Existing percent-encoded `DATABASE_URL` credentials also work without this override and are decoded only once. Usernames inside the URL still need URL encoding. A raw `#` inside the URL password is rejected with a configuration message instead of silently using the wrong connection details.

In Amplify, set `DATABASE_PASSWORD` alongside the placeholder URL, or add it to the same Secrets Manager JSON as `DATABASE_URL`. If a Secrets Manager secret is configured, its credentials take precedence together. Shell overrides for a different database must set or unset `DATABASE_PASSWORD` as well as `DATABASE_URL`.

Local commands load `DATABASE_URL` from the project's ignored `.env` file. A connection URL already set in the shell takes precedence, so you can use separate migration and runtime credentials as shown below.

From PowerShell on a machine that can connect to the database:

```powershell
cd D:\RakeshProjects\ProjectTracker
npm ci
npm run db:generate

# Provide the migration account URL in this shell.
$dbUrl = Read-Host 'MySQL migration connection URL' -AsSecureString
try {
    $env:DATABASE_URL = [pscredential]::new('trackline', $dbUrl).GetNetworkCredential().Password
    npm run db:deploy
    if ($LASTEXITCODE) { throw 'Prisma migration failed.' }
} finally {
    $dbUrl.Dispose()
    Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
}

# Use the restricted runtime account URL to initialize the admin and run locally.
$dbUrl = Read-Host 'MySQL runtime connection URL' -AsSecureString
$env:DATABASE_URL = [pscredential]::new('trackline', $dbUrl).GetNetworkCredential().Password
$dbUrl.Dispose()
$env:TRACKLINE_ADMIN_USERNAME = Read-Host 'Super admin username'
$env:TRACKLINE_ADMIN_NAME = Read-Host 'Display name'
$adminPassword = Read-Host 'Super admin password (12–128 characters)' -AsSecureString
try {
    $env:TRACKLINE_ADMIN_PASSWORD = [pscredential]::new('trackline', $adminPassword).GetNetworkCredential().Password
    npm run init-admin
    if ($LASTEXITCODE) { throw 'Super admin initialization failed.' }
} finally {
    $adminPassword.Dispose()
    Remove-Item Env:TRACKLINE_ADMIN_PASSWORD -ErrorAction SilentlyContinue
}
npm start
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). Remove `Env:DATABASE_URL` from the shell when finished. Admin initialization runs once per database.

If a MySQL schema already contains real Trackline data from the earlier version, back it up and compare its tables with the initial migration before baselining. If they match, record the migration with `npx prisma migrate resolve --applied 20261116000100_initial`, then use `npm run db:deploy` for future migrations. Existing unrelated databases should use a dedicated new schema. Prisma Migrate does not copy data from a different database.

`npm run build` generates Prisma Client and checks the app. `npm test` runs the standalone tests. To also run the integration tests, set `MYSQL_TEST=1` and provide `DATABASE_URL` for a disposable MySQL server. The tests create and delete randomly named schemas.

## Add team accounts

1. In the sidebar, select **Team members** and enter a display name, username, and unique temporary password for each teammate.
2. Share the workspace URL and username with the teammate. Give them the temporary password through a private channel. They must replace it before they can see or update work.
3. To help someone regain access, use **Reset password** in their account row. A reset signs them out of their existing sessions.

Only the super admin can manage accounts. Members can view and update all projects and their usernames appear in item history.

## Create projects and move incidents

Select the **+** beside **Projects** as super admin to add an option to the **Project** dropdown. The migration registers projects from existing work items. For CSV import, create any additional projects before uploading the file.

Super admins can change the **Project** in an existing item's **Item details**, including subtasks. This moves only the selected item; parent, child and dependency links stay intact. Members can edit other item details but cannot move existing items between projects. Project changes are recorded in activity history.

The **Board** shows only top-level work items. Subtasks remain available inside their parent item's review popup and in **All work**. Board counts, filters and CSV export follow the same top-level-only selection. Only top-level items can create subtasks; subtasks cannot contain additional subtasks. Existing nested items remain accessible for review and editing.

Search accepts exact task or subtask IDs such as `TL-046`, `TL-46`, `#46` or `46`, ignoring casing and leading zeros. In **All work**, a subtask ID shows that subtask directly. On the **Board**, it shows the subtask's parent item, where the subtask can be opened. Existing project, status and archive filters still apply.

Moving an item into **In review** requires all of its child subtasks to be **Done**. A popup lists the pending task IDs when the move is blocked. This applies to board moves, item edits and API updates, including subtasks that have their own children. Items without children can enter review normally; a resolution is still required. Existing items already in review remain editable.

On **Board**, drag a card into the destination column, or use its **Move to…** dropdown with a keyboard or touch screen. Moving a card records a status change in its activity. Moving to **Done** opens the item for a resolution when one is missing.

## What the workflow needs

| Where the spreadsheet breaks down | How Trackline handles it |
| --- | --- |
| An action has no clear owner or next step | A work item groups its project, type, assignee, priority, due date, and current status under a stable ID. Items without an assignee appear in Needs attention. |
| Updates get lost during handoffs | An item carries its own discussion and time-stamped work logs. Changes record the author and previous and new values. Activity shows the latest 100 events across the workspace. |
| Old issues go unnoticed | Overview surfaces overdue, blocked, unassigned, and stale work. A seven-day gap in updates marks an open item stale. Click a metric to see the matching items. |
| A fix is marked done without recording the outcome | Done requires a resolution. Record what changed and how you verified it. Reopening preserves the earlier discussion and changes. |
| Review meetings require rebuilding the spreadsheet view | All work and Board offer search and filters for project, status, type, priority, and owner. The board groups items by status. CSV export follows the current filters. |
| Existing work is stranded in Excel | Import a UTF-8 CSV with a header row. Validation reports the first bad record and rejects the entire batch so corrections can be made safely. |

## Move the existing Excel tracker

1. In Trackline, select **Import from CSV** and download the template.
2. Map your worksheet columns to the template and save as **CSV UTF-8 (Comma delimited)**. Title and Project are required. Due dates use `YYYY-MM-DD`.
3. Normalize statuses to To do, In progress, Blocked, In review, or Done. Provide a resolution for Done items. Copy historical summaries into Description or Resolution. CSV import creates new items on each run, so check the file before importing it again.

Ongoing discussions and work logs go in an item's **Discussion & activity** panel. The filtered CSV export covers work-item fields. The database backup preserves the complete timeline.

## Deploy to Amplify Hosting

Trackline uses one Amplify Hosting compute deployment for the dashboard and the Node API. Prisma connects from that backend to your MySQL host over TCP with TLS. No separate Lambda function or API Gateway is provisioned.

1. **Check database reachability.** The MySQL host and port must be reachable from the Amplify runtime. A private-only RDS endpoint in an isolated VPC cannot be reached by adding an IAM role or a connection URL. Keep an isolated database private. For that case, run the same Trackline server on a host on its network, or use an approved TLS endpoint that Amplify can reach. For another MySQL provider, check its firewall and TLS requirements.
2. **Prepare the schema and admin.** Follow the Prisma migration and admin steps above from a machine with database access. Apply future migrations from that machine. The Amplify build generates the client and deploys code without modifying your database.
3. **Store the runtime connection URL.** Create one AWS Secrets Manager secret with JSON keys `DATABASE_URL` and, if needed, `DATABASE_CA_PEM` containing the trusted CA certificate in PEM format. Use the restricted runtime user. Give the Amplify **SSR compute role** permission to read that one secret with `secretsmanager:GetSecretValue`. AWS-managed secret encryption requires no additional KMS policy on the role. For a customer-managed KMS key, allow the role to decrypt with that key.
4. **Deploy the repository.** Connect a Git repository with Trackline at its root and use the included `amplify.yml` and Amplify web compute hosting. Set `TRACKLINE_ORIGIN` to your exact Amplify HTTPS URL, with no trailing slash, and `TRACKLINE_DATABASE_SECRET_ARN` to the secret ARN. The build bundles only the URL of the app and secret ARN. The server reads the MySQL credentials at runtime.
5. **Share the Amplify URL.** Sign in with the super admin, create team accounts, and verify a member can sign in and update a ticket.

If your existing Amplify app is configured for static hosting, switch its platform to `WEB_COMPUTE` before redeploying. See [AWS's custom Node server deployment example](https://docs.aws.amazon.com/amplify/latest/userguide/deploy-express-server.html) and [SSR compute role setup](https://docs.aws.amazon.com/amplify/latest/userguide/amplify-SSR-compute-role.html).

## Scope and next decisions

Description images upload in small parts so multiple screenshots can be saved through Amplify. Save changes also posts a pending discussion comment or work log together with the incident changes. Pending image parts expire after 24 hours and are cleaned up during subsequent uploads.

Apply the included Prisma migrations before deploying this version. The runtime database account needs SELECT, INSERT, UPDATE and DELETE on the new `image_uploads` table as well as the existing application tables.

The remaining team decisions are who owns backups, which workbook columns need mapping, and whether overdue alerts should be sent somewhere outside the dashboard. Scheduled alerts and project-level permissions are outside the current implementation.

