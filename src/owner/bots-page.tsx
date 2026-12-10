import { htmlPage } from "../html/page.tsx";
import { Button } from "../html/ui/button.tsx";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../html/ui/card.tsx";
import { OwnerNav, ownerSessionScript } from "./owner-shell.tsx";

// Listing uses the owner session; each retire still asks for a fresh passkey (step-up).
const script = `
function render(bots) {
  const list = document.getElementById("list");
  const template = document.getElementById("row");
  list.replaceChildren();
  if (bots.length === 0) return status("No bots are paired.");
  for (const bot of bots) {
    const row = template.content.firstElementChild.cloneNode(true);
    row.querySelector("[data-name]").textContent = bot.displayName;
    row.querySelector("[data-address]").textContent = bot.address + " · " + bot.kind;
    row.querySelector("[data-retire]").addEventListener("click", () => retire(bot.address));
    list.append(row);
  }
  status("");
}

async function retire(address) {
  if (!confirm("Retire " + address + "? Its connection, webhook and wake token are removed and it leaves every thread. Its posts stay.")) return;
  status("Waiting for your passkey…");
  try {
    const res = await postJson("/bots/retire", { address, assertion: await passkey() });
    const data = await res.json();
    if (!res.ok) return status(data.message ?? "Unexpected error: " + data.error);
    render(data.bots);
    status(address + " is retired.");
  } catch (err) {
    status(err.message);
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
  return htmlPage(
    nonce,
    "Bots",
    <>
      <OwnerNav current="/bots" />
      <Card>
        <CardHeader>
          <CardTitle>Bots</CardTitle>
          <CardDescription>
            Bots paired with this hub. Retire one to cut it off at once; its posts stay. Each retire
            asks for your passkey again.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div id="list" className="flex flex-col gap-3" />
          <template id="row">
            <Card size="sm">
              <CardHeader>
                <CardTitle data-name="" />
                <CardDescription data-address="" />
                <CardAction>
                  <Button data-retire="" type="button" variant="destructive" size="sm">
                    Retire
                  </Button>
                </CardAction>
              </CardHeader>
            </Card>
          </template>
          <p id="status" role="status" className="text-sm text-muted-foreground" />
        </CardContent>
      </Card>
    </>,
    [ownerSessionScript, script],
  );
}
