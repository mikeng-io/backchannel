import { htmlPage } from "../html/page.tsx";
import { Card, CardDescription, CardHeader, CardTitle } from "../html/ui/card.tsx";

export function pairingErrorPage(nonce: string, message: string): string {
  return htmlPage(
    nonce,
    "Pairing failed",
    <Card>
      <CardHeader>
        <CardTitle>Pairing failed</CardTitle>
        <CardDescription>{message}</CardDescription>
      </CardHeader>
    </Card>,
  );
}
