import { ScrollText } from "lucide-react";
import { Badge } from "../html/ui/badge.tsx";
import { Button } from "../html/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../html/ui/card.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../html/ui/empty.tsx";
import { Label } from "../html/ui/label.tsx";
import { NativeSelect, NativeSelectOption } from "../html/ui/native-select.tsx";
import { Skeleton } from "../html/ui/skeleton.tsx";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../html/ui/table.tsx";
import { ownerPage } from "./owner-shell.tsx";

// Event fields include bot-chosen names: textContent only, never innerHTML.
const script = `
let nextBefore = null;
let filter = "";
let loading = false;

function badgeFor(evt) {
  const variant = /failed|rejected/.test(evt) ? "destructive" : /paired|claimed|session_started/.test(evt) ? "default" : "secondary";
  const badge = $("badges").content.querySelector("[data-variant=" + variant + "]").cloneNode(true);
  badge.textContent = evt;
  return badge;
}

function eventRow(e) {
  const row = $("event-row").content.firstElementChild.cloneNode(true);
  row.querySelector("[data-evt]").append(badgeFor(e.evt));
  const time = row.querySelector("[data-time]");
  time.textContent = relative(e.at);
  time.title = when(e.at);
  row.querySelector("[data-abs]").textContent = when(e.at);
  row.querySelector("[data-bot]").textContent = e.bot === null ? "" : e.bot;
  row.querySelector("[data-detail]").textContent = e.detail === null ? "" : JSON.stringify(e.detail);
  return row;
}

async function loadEvents(reset) {
  if (loading) return;
  loading = true;
  const older = $("older");
  older.disabled = true;
  if (reset) {
    nextBefore = null;
    $("events").replaceChildren();
    $("skeleton").hidden = false;
    $("table").hidden = true;
    $("empty").hidden = true;
  }
  const query = new URLSearchParams({ limit: "50" });
  if (nextBefore !== null) query.set("before", String(nextBefore));
  if (filter !== "") query.set("bot", filter);
  const data = await ownerGet("/owner/api/activity?" + query);
  loading = false;
  older.disabled = false;
  $("skeleton").hidden = true;
  if (!data) return;
  const list = $("events");
  for (const e of data.events) list.append(eventRow(e));
  nextBefore = data.nextBefore;
  older.hidden = nextBefore === null;
  const none = list.childElementCount === 0;
  $("empty").hidden = !none;
  $("table").hidden = none;
}

async function loadBots() {
  const data = await ownerGet("/owner/api/bots");
  if (!data) return;
  const select = $("bot");
  for (const bot of data.bots) {
    const option = document.createElement("option");
    option.value = bot.address;
    option.textContent = bot.displayName + " (" + bot.address + ")";
    select.append(option);
  }
}

$("bot").addEventListener("change", (event) => {
  filter = event.target.value;
  loadEvents(true);
});
$("older").addEventListener("click", () => loadEvents(false));
afterSignIn = () => { loadBots(); return loadEvents(true); };
loadBots();
loadEvents(true);
`;

export function activityPage(nonce: string): string {
  return ownerPage(
    nonce,
    "Activity",
    "/activity",
    <Card>
      <CardHeader>
        <CardTitle>Activity</CardTitle>
        <CardDescription>
          Pairings, retirements, webhook failures, flood rejections and passkey rejections from the
          last 30 days, newest first.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex max-w-sm flex-col gap-2">
          <Label htmlFor="bot">Bot</Label>
          <NativeSelect id="bot" name="bot" className="w-full">
            <NativeSelectOption value="">All bots</NativeSelectOption>
          </NativeSelect>
        </div>
        <div id="skeleton" className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
        <Empty id="empty" hidden className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ScrollText aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>No activity</EmptyTitle>
            <EmptyDescription>
              Nothing recorded in the last 30 days for this selection.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
        <Table id="table" hidden className="max-md:block">
          <TableHeader className="max-md:hidden">
            <TableRow>
              <TableHead>Time</TableHead>
              <TableHead>Event</TableHead>
              <TableHead>Bot</TableHead>
              <TableHead>Detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody id="events" className="max-md:block" />
        </Table>
        <template id="event-row">
          <TableRow className="max-md:flex max-md:flex-col max-md:gap-1 max-md:py-3">
            <TableCell className="align-top whitespace-nowrap text-muted-foreground max-md:p-0">
              <time data-time="" />
              <span data-abs="" className="block text-xs max-md:hidden" />
            </TableCell>
            <TableCell data-evt="" className="align-top max-md:p-0" />
            <TableCell
              data-bot=""
              className="align-top font-mono text-xs break-all whitespace-normal max-md:p-0"
            />
            <TableCell
              data-detail=""
              className="align-top font-mono text-xs break-all whitespace-normal text-muted-foreground max-md:p-0"
            />
          </TableRow>
        </template>
        <template id="badges">
          <Badge variant="default" data-variant="default" />
          <Badge variant="secondary" data-variant="secondary" />
          <Badge variant="destructive" data-variant="destructive" />
        </template>
        <div>
          <Button id="older" type="button" variant="outline" hidden>
            Load older
          </Button>
        </div>
      </CardContent>
    </Card>,
    script,
  );
}
