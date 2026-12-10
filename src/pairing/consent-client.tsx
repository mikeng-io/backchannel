// Browser entry, bundled by scripts/build-ui.ts and inlined into the consent page. It hydrates the
// server-rendered kind and scope choices so the Radix radio group and checkboxes respond to input.

import { hydrateRoot } from "react-dom/client";
import { CHOICES_ID_PREFIX, ConsentChoices, isKind } from "./consent-choices.tsx";

// The project compiles against Worker types, which have no DOM; this is the one DOM call used.
declare const document: { getElementById(id: string): Element | null };

const root = document.getElementById("consent-choices");
const kind = root?.getAttribute("data-default-kind");
if (root && isKind(kind)) {
  hydrateRoot(root, <ConsentChoices defaultKind={kind} />, {
    identifierPrefix: CHOICES_ID_PREFIX,
  });
}
