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

// Each action asks for the owner's passkey: one to list the bots, one per retire.
const script = `
const status = (text) => { document.getElementById("status").textContent = text; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function passkey() {
  const optionsRes = await fetch("/bots/passkey-options", { method: "POST" });
  if (!optionsRes.ok) throw new Error("Could not start passkey approval.");
  try {
    const options = PublicKeyCredential.parseRequestOptionsFromJSON(await optionsRes.json());
    return await navigator.credentials.get({ publicKey: options });
  } catch (err) {
    throw new Error("Passkey approval did not complete (" + err.name + ").");
  }
}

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
    const res = await post("/bots/retire", { address, assertion: await passkey() });
    const data = await res.json();
    if (!res.ok) return status(data.message ?? "Unexpected error: " + data.error);
    render(data.bots);
    status(address + " is retired.");
  } catch (err) {
    status(err.message);
  }
}

document.getElementById("show").addEventListener("click", async () => {
  status("Waiting for your passkey…");
  try {
    const res = await post("/bots/list", { assertion: await passkey() });
    const data = await res.json();
    if (!res.ok) return status(data.message ?? "Unexpected error: " + data.error);
    document.getElementById("show").hidden = true;
    render(data.bots);
  } catch (err) {
    status(err.message);
  }
});
`;

export function botsPage(nonce: string): string {
  return htmlPage(
    nonce,
    "Bots",
    <Card>
      <CardHeader>
        <CardTitle>Bots</CardTitle>
        <CardDescription>
          Bots paired with this hub. Retire one to cut it off at once; its posts stay.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div>
          <Button id="show" type="button">
            Show bots with passkey
          </Button>
        </div>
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
    </Card>,
    [script],
  );
}
