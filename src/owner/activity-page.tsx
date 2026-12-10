import { htmlPage } from "../html/page.tsx";
import { Button } from "../html/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../html/ui/card.tsx";
import { Input } from "../html/ui/input.tsx";
import { OwnerNav, ownerSessionScript } from "./owner-shell.tsx";

// Event fields include bot-chosen names: textContent only, never innerHTML.
const script = `
let nextBefore = null;
let filter = "";

function eventRow(e) {
  const row = document.getElementById("event-row").content.firstElementChild.cloneNode(true);
  row.querySelector("[data-evt]").textContent = e.evt;
  row.querySelector("[data-meta]").textContent = when(e.at) + (e.bot === null ? "" : " · " + e.bot);
  row.querySelector("[data-detail]").textContent = e.detail === null ? "" : JSON.stringify(e.detail);
  return row;
}

async function loadEvents(reset) {
  if (reset) {
    nextBefore = null;
    document.getElementById("events").replaceChildren();
  }
  const query = new URLSearchParams({ limit: "50" });
  if (nextBefore !== null) query.set("before", String(nextBefore));
  if (filter !== "") query.set("bot", filter);
  const data = await ownerGet("/owner/api/activity?" + query);
  if (!data) return;
  const list = document.getElementById("events");
  for (const e of data.events) list.append(eventRow(e));
  nextBefore = data.nextBefore;
  document.getElementById("older").hidden = nextBefore === null;
  status(list.childElementCount === 0 ? "No events recorded." : "");
}

document.getElementById("filter").addEventListener("submit", (event) => {
  event.preventDefault();
  filter = document.getElementById("bot").value.trim();
  loadEvents(true);
});
document.getElementById("older").addEventListener("click", () => loadEvents(false));
afterSignIn = () => loadEvents(true);
loadEvents(true);
`;

export function activityPage(nonce: string): string {
  return htmlPage(
    nonce,
    "Activity",
    <>
      <OwnerNav current="/activity" />
      <Card>
        <CardHeader>
          <CardTitle>Activity</CardTitle>
          <CardDescription>
            Pairings, retirements, webhook failures, flood rejections and passkey rejections from
            the last 30 days, newest first.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <form id="filter" className="flex gap-2">
            <Input id="bot" name="bot" placeholder="Filter by bot address" aria-label="Bot" />
            <Button type="submit" variant="outline">
              Filter
            </Button>
          </form>
          <div id="events" className="flex flex-col divide-y" />
          <template id="event-row">
            <div className="flex flex-col gap-0.5 py-2 text-sm">
              <span data-evt="" className="font-medium" />
              <span data-meta="" className="break-all text-muted-foreground" />
              <span data-detail="" className="font-mono text-xs break-all text-muted-foreground" />
            </div>
          </template>
          <div>
            <Button id="older" type="button" variant="outline" hidden>
              Load older
            </Button>
          </div>
          <p id="status" role="status" className="text-sm text-muted-foreground" />
        </CardContent>
      </Card>
    </>,
    [ownerSessionScript, script],
  );
}
