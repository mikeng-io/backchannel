// Shared shell for the few server-rendered pages (owner setup, bot approval).

const style = `
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 4rem auto; padding: 0 1rem; color: #111; }
  input, select, button { font: inherit; padding: .5rem .75rem; }
  input[type=text], input[type=password], select { width: 100%; box-sizing: border-box; margin: .25rem 0 1rem; }
  fieldset { border: 1px solid #ccc; margin: 0 0 1rem; }
  .warn { background: #fff4d6; padding: .5rem .75rem; }
  #status { min-height: 1.5em; }
`;

/** Escapes text for HTML element content and double-quoted attribute values. */
export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export function htmlPage(nonce: string, title: string, body: string, script?: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style nonce="${nonce}">${style}</style>
</head>
<body>
${body}
${script === undefined ? "" : `<script nonce="${nonce}">${script}</script>`}
</body>
</html>`;
}

export function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");
}

export function htmlHeaders(headers: Headers, nonce: string): Headers {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", contentSecurityPolicy(nonce));
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cache-Control", "no-store");
  return headers;
}
