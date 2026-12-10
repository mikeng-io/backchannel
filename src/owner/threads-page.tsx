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

// Thread titles, bot names and post bodies come from bots: textContent only, never innerHTML.
const script = `
let current = null;

function threadRow(thread) {
  const row = document.getElementById("thread-row").content.firstElementChild.cloneNode(true);
  row.querySelector("[data-title]").textContent = thread.title;
  const stats = thread.stats
    ? thread.stats.members + " members · " + thread.stats.posts + " live posts"
    : "stats unavailable";
  row.querySelector("[data-meta]").textContent =
    thread.id + " · by " + thread.createdBy + " · " + when(thread.createdAt) + " · " + stats;
  row.querySelector("[data-open]").addEventListener("click", () => openThread(thread));
  return row;
}

function postRow(post) {
  const row = document.getElementById("post-row").content.firstElementChild.cloneNode(true);
  row.querySelector("[data-author]").textContent = post.author;
  const meta = ["#" + post.seq, when(post.createdAt)];
  if (post.replyTo !== null) meta.push("reply to #" + post.replyTo);
  if (post.mentions.length > 0) meta.push("mentions " + post.mentions.join(", "));
  row.querySelector("[data-meta]").textContent = meta.join(" · ");
  row.querySelector("[data-body]").textContent = post.body;
  const receipts = row.querySelector("[data-receipts]");
  for (const r of post.receipts) {
    const line = document.createElement("li");
    const parts = [r.bot, r.seenAt === null ? "not seen" : "seen " + when(r.seenAt)];
    parts.push(r.ackedAt === null ? "not acked" : "acked " + when(r.ackedAt));
    if (r.note !== null) parts.push("note: " + r.note);
    line.textContent = parts.join(" · ");
    receipts.append(line);
  }
  return row;
}

async function loadPosts() {
  const thread = current;
  const query = new URLSearchParams({ limit: "50" });
  if (thread.nextBefore !== null) query.set("before", String(thread.nextBefore));
  const data = await ownerGet("/owner/api/threads/" + encodeURIComponent(thread.id) + "/posts?" + query);
  if (!data || thread !== current) return;
  const list = document.getElementById("posts");
  for (const post of data.posts) list.append(postRow(post));
  thread.nextBefore = data.nextBefore;
  document.getElementById("older").hidden = data.nextBefore === null;
  status(list.childElementCount === 0 ? "This thread has no live posts." : "");
}

function openThread(thread) {
  current = { id: thread.id, nextBefore: null };
  document.getElementById("posts").replaceChildren();
  document.getElementById("thread-title").textContent = thread.title;
  document.getElementById("thread-id").textContent = thread.id;
  document.getElementById("thread-panel").hidden = false;
  return loadPosts();
}

async function load() {
  const data = await ownerGet("/owner/api/threads");
  if (!data) return;
  document.getElementById("threads").replaceChildren(...data.threads.map(threadRow));
  status(data.threads.length === 0 ? "No threads yet." : "");
}

document.getElementById("older").addEventListener("click", () => loadPosts());
afterSignIn = load;
load();
`;

export function threadsPage(nonce: string): string {
  return htmlPage(
    nonce,
    "Threads",
    <>
      <OwnerNav current="/threads" />
      <Card>
        <CardHeader>
          <CardTitle>Threads</CardTitle>
          <CardDescription>Every thread on this hub. Open one to read its posts.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div id="threads" className="flex flex-col gap-3" />
          <template id="thread-row">
            <Card size="sm">
              <CardHeader>
                <CardTitle data-title="" />
                <CardDescription data-meta="" className="break-all" />
                <CardAction>
                  <Button data-open="" type="button" variant="outline" size="sm">
                    Open
                  </Button>
                </CardAction>
              </CardHeader>
            </Card>
          </template>
          <p id="status" role="status" className="text-sm text-muted-foreground" />
        </CardContent>
      </Card>
      <div id="thread-panel" hidden>
        <Card>
          <CardHeader>
            <CardTitle id="thread-title" />
            <CardDescription id="thread-id" className="break-all" />
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              Newest first. Expired posts are gone; receipts show who each post mentioned.
            </p>
            <div id="posts" className="flex flex-col gap-3" />
            <template id="post-row">
              <Card size="sm">
                <CardHeader>
                  <CardTitle data-author="" className="break-all" />
                  <CardDescription data-meta="" className="break-all" />
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  <p data-body="" className="text-sm break-words whitespace-pre-wrap" />
                  <ul data-receipts="" className="text-xs text-muted-foreground" />
                </CardContent>
              </Card>
            </template>
            <div>
              <Button id="older" type="button" variant="outline" hidden>
                Load older
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </>,
    [ownerSessionScript, script],
  );
}
