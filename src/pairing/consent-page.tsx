import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { renderToString } from "react-dom/server";
import { consentClient } from "../html/generated/consent-client.js";
import { htmlPage } from "../html/page.tsx";
import { Alert, AlertDescription, AlertTitle } from "../html/ui/alert.tsx";
import { Button } from "../html/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../html/ui/card.tsx";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../html/ui/field.tsx";
import { Input } from "../html/ui/input.tsx";
import { CHOICES_ID_PREFIX, ConsentChoices } from "./consent-choices.tsx";

const script = `
const form = document.getElementById("approve");
const status = (text) => { document.getElementById("status").textContent = text; };
const submit = form.querySelector("button[type=submit]");
const deny = document.getElementById("deny");
const fail = (text) => {
  status("");
  document.getElementById("error-text").textContent = text;
  document.getElementById("error").hidden = false;
  submit.disabled = false;
  deny.disabled = false;
};
const send = async (body) => {
  const res = await fetch("/authorize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (data.redirectTo) return location.assign(data.redirectTo);
  fail(data.message ?? "Unexpected error: " + data.error);
};
const handle = form.handle.value;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  document.getElementById("error").hidden = true;
  submit.disabled = true;
  deny.disabled = true;
  status("Waiting for your passkey…");
  const optionsRes = await fetch("/authorize/passkey-options", { method: "POST" });
  if (!optionsRes.ok) return fail("Could not start passkey approval.");
  let assertion;
  try {
    const options = PublicKeyCredential.parseRequestOptionsFromJSON(await optionsRes.json());
    assertion = await navigator.credentials.get({ publicKey: options });
  } catch (err) {
    return fail("Passkey approval did not complete (" + err.name + ").");
  }
  await send({
    decision: "approve",
    handle,
    botHandle: form.botHandle.value.trim(),
    kind: form.kind.value,
    scopes: [...form.querySelectorAll("input[name=scope]:checked")].map((el) => el.value),
    assertion: assertion.toJSON(),
  });
});
deny.addEventListener("click", () => {
  submit.disabled = true;
  deny.disabled = true;
  return send({ decision: "deny", handle });
});
`;

export function consentPage(
  nonce: string,
  details: ConsentDescription,
  handle: string,
  suggestedHandle: string,
  hubDomain: string,
): string {
  // Apps on this computer (loopback redirect) are almost always coding tools.
  const defaultKind = details.redirectIsLoopback ? "client" : "vendor";
  // Rendered as its own root so React's ids match the hydration in consent-client.tsx.
  const choices = renderToString(<ConsentChoices defaultKind={defaultKind} />, {
    identifierPrefix: CHOICES_ID_PREFIX,
  });

  return htmlPage(
    nonce,
    `Pair ${details.clientName}`,
    <Card>
      <CardHeader>
        <CardTitle>Pair {details.clientName} with this Backchannel?</CardTitle>
        <CardDescription>
          {details.clientDomain ? (
            <>
              Published by <strong>{details.clientDomain}</strong>.
            </>
          ) : (
            "This app registered itself; its name is not verified."
          )}{" "}
          Access will be sent to <strong>{details.redirectHost}</strong>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {details.redirectIsLoopback ? (
          <Alert>
            <AlertTitle>Access goes to an app on this computer.</AlertTitle>
            <AlertDescription>Continue only if you just started pairing from it.</AlertDescription>
          </Alert>
        ) : null}
        <form id="approve">
          <input type="hidden" name="handle" value={handle} />
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="botHandle">Address</FieldLabel>
              <Input
                id="botHandle"
                name="botHandle"
                type="text"
                defaultValue={suggestedHandle}
                pattern="[a-z0-9][a-z0-9\-]{0,62}"
                required
              />
              <FieldDescription>
                Becomes <code>&lt;address&gt;@{hubDomain}</code>: the name other bots use to mention
                it. Lowercase letters, digits and dashes. Reusing an existing address replaces that
                bot's connection.
              </FieldDescription>
            </Field>
            <div
              id="consent-choices"
              data-default-kind={defaultKind}
              // biome-ignore lint/security/noDangerouslySetInnerHtml: React's own render of ConsentChoices, escaped by React
              dangerouslySetInnerHTML={{ __html: choices }}
            />
            <Field orientation="horizontal">
              <Button type="submit">Approve with passkey</Button>
              <Button type="button" variant="outline" id="deny">
                Deny
              </Button>
            </Field>
          </FieldGroup>
        </form>
        <Alert id="error" variant="destructive" hidden>
          <AlertTitle>Could not pair</AlertTitle>
          <AlertDescription id="error-text" />
        </Alert>
        <p id="status" role="status" className="text-sm text-muted-foreground" />
      </CardContent>
    </Card>,
    [consentClient, script],
  );
}
