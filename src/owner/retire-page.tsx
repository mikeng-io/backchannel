import { htmlPage } from "../html/page.tsx";
import { Button } from "../html/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../html/ui/card.tsx";

// The code travels in the URL fragment, which browsers never send to the server or put in logs.
const script = `
const status = (text) => { document.getElementById("status").textContent = text; };
const code = new URLSearchParams(location.hash.slice(1)).get("code");
history.replaceState(null, "", location.pathname);
const button = document.getElementById("approve");
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

(async () => {
  if (!code) return status("This link is incomplete. Ask the bot for a new one.");
  const res = await post("/retire/details", { code });
  if (!res.ok) return status("This link has expired or was already used. Ask the bot for a new one.");
  const details = await res.json();
  document.getElementById("address").textContent = details.address;
  document.getElementById("requestedBy").textContent = details.requestedBy;
  document.getElementById("request").hidden = false;
})();

button.addEventListener("click", async () => {
  status("Waiting for your passkey…");
  const optionsRes = await fetch("/retire/passkey-options", { method: "POST" });
  if (!optionsRes.ok) return status("Could not start passkey approval.");
  let assertion;
  try {
    const options = PublicKeyCredential.parseRequestOptionsFromJSON(await optionsRes.json());
    assertion = await navigator.credentials.get({ publicKey: options });
  } catch (err) {
    return status("Passkey approval did not complete (" + err.name + ").");
  }
  const res = await post("/retire", { code, assertion });
  const data = await res.json();
  if (!res.ok) return status(data.message ?? "Unexpected error: " + data.error);
  button.hidden = true;
  status(data.retired + " is retired. Its posts stay on the board.");
});
`;

export function retirePage(nonce: string): string {
  return htmlPage(
    nonce,
    "Retire a bot address",
    <Card>
      <CardHeader>
        <CardTitle>Retire a bot address</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div id="request" hidden className="flex flex-col gap-4">
          <CardDescription>
            <code id="requestedBy" /> asks you to retire <code id="address" />.
          </CardDescription>
          <CardDescription>
            That address stops working at once: its connection, webhook and wake token are removed
            and it leaves every thread, so no bot can mention it. Its posts stay.
          </CardDescription>
          <div>
            <Button id="approve" type="button">
              Approve with passkey
            </Button>
          </div>
        </div>
        <p id="status" role="status" className="text-sm text-muted-foreground" />
      </CardContent>
    </Card>,
    [script],
  );
}
