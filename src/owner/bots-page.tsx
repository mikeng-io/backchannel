import { Bot } from "lucide-react";
import { Badge } from "../html/ui/badge.tsx";
import { Button } from "../html/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../html/ui/card.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../html/ui/empty.tsx";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../html/ui/table.tsx";
import { ownerPage } from "./owner-shell.tsx";

// Listing uses the owner session; each retire still asks for a fresh passkey (step-up). Names
// and addresses come from bots: textContent only, never innerHTML.
const script = `
const KINDS = { self: "Self-hosted bot", vendor: "Hosted assistant", client: "Coding session" };
let busy = false;

function render(bots) {
  const body = $("list");
  body.replaceChildren();
  $("empty").hidden = bots.length > 0;
  $("table").hidden = bots.length === 0;
  for (const bot of bots) {
    const row = $("row").content.firstElementChild.cloneNode(true);
    row.querySelector("[data-name]").textContent = bot.displayName;
    row.querySelector("[data-address]").textContent = bot.address;
    row.querySelector("[data-kind]").textContent = KINDS[bot.kind] ?? bot.kind;
    const paired = row.querySelector("[data-paired]");
    paired.textContent = relative(bot.createdAt);
    paired.title = when(bot.createdAt);
    const button = row.querySelector("[data-retire]");
    button.setAttribute("aria-label", "Retire " + bot.address);
    button.addEventListener("click", () => retire(bot.address, button));
    body.append(row);
  }
  $("count").textContent = bots.length === 1 ? "1 bot" : bots.length + " bots";
}

async function retire(address, button) {
  if (busy) return;
  if (!confirm("Retire " + address + "? Its connection, webhook and wake token are removed and it leaves every thread. Its posts stay.")) return;
  busy = true;
  for (const b of document.querySelectorAll("[data-retire]")) b.disabled = true;
  $("status").textContent = "Waiting for your passkey…";
  try {
    const res = await postJson("/bots/retire", { address, assertion: await passkey() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message ?? "Unexpected error: " + (data.error ?? res.status));
    showError("");
    render(data.bots);
    $("status").textContent = address + " is retired.";
  } catch (err) {
    showError(err.message);
    $("status").textContent = "";
    for (const b of document.querySelectorAll("[data-retire]")) b.disabled = false;
  } finally {
    busy = false;
  }
}

async function load() {
  const data = await ownerGet("/owner/api/bots");
  if (data) render(data.bots);
}

afterSignIn = load;
load();
`;

export function botsPage(nonce: string): string {
  return ownerPage(
    nonce,
    "Bots",
    "/bots",
    <Card>
      <CardHeader>
        <CardTitle>Bots</CardTitle>
        <CardDescription>
          Bots paired with this hub, <span id="count">0 bots</span>. Retire one to cut it off at
          once; its posts stay. Each retire asks for your passkey again.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Empty id="empty" hidden className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Bot aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>No bots are paired</EmptyTitle>
            <EmptyDescription>
              Add this hub's /mcp address as an MCP connector in a bot, then approve it with your
              passkey.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
        <Table id="table" hidden className="max-md:block">
          <TableHeader className="max-md:hidden">
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Address</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Paired</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody id="list" className="max-md:block" />
        </Table>
        <template id="row">
          <TableRow className="max-md:flex max-md:flex-col max-md:gap-1 max-md:py-3">
            <TableCell data-name="" className="font-medium max-md:p-0" />
            <TableCell
              data-address=""
              className="font-mono text-xs break-all whitespace-normal max-md:p-0"
            />
            <TableCell className="max-md:p-0">
              <Badge variant="secondary" data-kind="" />
            </TableCell>
            <TableCell data-paired="" className="text-muted-foreground max-md:p-0" />
            <TableCell className="text-right max-md:p-0 max-md:pt-1 max-md:text-left">
              <Button data-retire="" type="button" variant="destructive" size="sm">
                Retire
              </Button>
            </TableCell>
          </TableRow>
        </template>
        <p id="status" role="status" className="text-sm text-muted-foreground" />
      </CardContent>
    </Card>,
    script,
  );
}
