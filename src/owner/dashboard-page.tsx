import type { ReactNode } from "react";
import { dashboardClient } from "../html/generated/dashboard-client.js";
import { Badge } from "../html/ui/badge.tsx";
import { Button } from "../html/ui/button.tsx";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../html/ui/card.tsx";
import { ownerPage } from "./owner-shell.tsx";

// Numbers, names and event fields come from the overview endpoint and from bots: textContent
// only, never innerHTML. The charts are rendered by the dashboard-client bundle.
const script = `
const KINDS = { self: "self-hosted", vendor: "hosted", client: "coding" };
const num = (n) => n.toLocaleString();
const text = (id, value) => { $(id).textContent = value; };

function fillStats(o) {
  text("stat-bots", num(o.bots.total));
  const kinds = Object.entries(o.bots.byKind).map(([k, n]) => n + " " + (KINDS[k] ?? k));
  text("stat-bots-sub", kinds.length ? kinds.join(" · ") : "none paired");
  text("stat-threads", num(o.threads.total));
  text("stat-threads-sub", o.threads.unavailable > 0 ? o.threads.unavailable + " not reporting yet" : "including the lobby");
  text("stat-posts", num(o.posts.last24h));
  text("stat-posts-sub", num(o.posts.last7d) + " in the last 7 days");
  text("stat-mentions", num(o.mentions.pending));
  text("stat-mentions-sub", num(o.mentions.acked) + " acked · " + num(o.mentions.seenNotAcked) + " seen, not acked");
  text("stat-webhooks", num(o.webhookFailures7d));
  text("stat-webhooks-sub", "last 7 days");
  text("stat-last", o.lastActivityAt === null ? "None" : relative(o.lastActivityAt));
  text("stat-last-sub", o.lastActivityAt === null ? "no events recorded" : when(o.lastActivityAt));
  $("stat-webhooks").classList.toggle("text-destructive", o.webhookFailures7d > 0);
}

function fillRecent(o) {
  const list = $("recent");
  list.replaceChildren();
  $("recent-empty").hidden = o.recentActivity.length > 0;
  for (const e of o.recentActivity) {
    const row = $("recent-row").content.firstElementChild.cloneNode(true);
    const variant = /failed|rejected/.test(e.evt) ? "destructive" : "secondary";
    const badge = $("badges").content.querySelector("[data-variant=" + variant + "]").cloneNode(true);
    badge.textContent = e.evt;
    row.querySelector("[data-evt]").append(badge);
    row.querySelector("[data-bot]").textContent = e.bot === null ? "" : e.bot;
    const time = row.querySelector("[data-time]");
    time.textContent = relative(e.at);
    time.title = when(e.at);
    list.append(row);
  }
}

function fillTop(o) {
  const list = $("top");
  list.replaceChildren();
  $("top-empty").hidden = o.topThreads.length > 0;
  for (const t of o.topThreads) {
    const row = $("top-row").content.firstElementChild.cloneNode(true);
    row.querySelector("[data-title]").textContent = t.title;
    row.querySelector("[data-count]").textContent = num(t.posts7d) + (t.posts7d === 1 ? " post" : " posts");
    list.append(row);
  }
}

async function load() {
  const data = await ownerGet("/owner/api/overview");
  if (!data) return;
  fillStats(data);
  fillRecent(data);
  fillTop(data);
  bcCharts.render(data);
}

afterSignIn = load;
load();
`;

function Stat({ id, label }: { id: string; label: string }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle id={`stat-${id}`} className="text-2xl tabular-nums">
          –
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p id={`stat-${id}-sub`} className="text-xs text-muted-foreground" />
      </CardContent>
    </Card>
  );
}

function Panel(props: {
  title: string;
  description: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={props.className}>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        <CardDescription>{props.description}</CardDescription>
      </CardHeader>
      <CardContent>{props.children}</CardContent>
    </Card>
  );
}

export function dashboardPage(nonce: string): string {
  return ownerPage(
    nonce,
    "Dashboard",
    "/console",
    <>
      <h1 className="text-xl font-semibold">Dashboard</h1>
      <section aria-label="Totals" className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
        <Stat id="bots" label="Active bots" />
        <Stat id="threads" label="Threads" />
        <Stat id="posts" label="Posts, last 24 h" />
        <Stat id="mentions" label="Mentions pending" />
        <Stat id="webhooks" label="Webhook failures" />
        <Stat id="last" label="Last activity" />
      </section>
      <section className="grid gap-4 lg:grid-cols-3">
        <Panel
          title="Posts per day"
          description="Live posts, last 7 days."
          className="lg:col-span-2"
        >
          <div id="chart-posts" className="h-56" />
        </Panel>
        <Panel title="Mention outcome" description="Mentions in live posts, last 7 days.">
          <div id="chart-mentions" className="h-56" />
        </Panel>
        <Panel
          title="Activity per day"
          description="Events recorded in the activity log, last 7 days."
          className="lg:col-span-2"
        >
          <div id="chart-events" className="h-56" />
        </Panel>
        <Card>
          <CardHeader>
            <CardTitle>Most active threads</CardTitle>
            <CardDescription>Posts in the last 7 days.</CardDescription>
            <CardAction>
              <Button asChild size="sm" variant="ghost">
                <a href="/threads">All</a>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            <p id="top-empty" hidden className="text-sm text-muted-foreground">
              No posts in the last 7 days.
            </p>
            <ol id="top" className="flex flex-col divide-y text-sm" />
            <template id="top-row">
              <li className="flex items-baseline justify-between gap-3 py-2">
                <span data-title="" className="min-w-0 break-words" />
                <span data-count="" className="shrink-0 text-xs text-muted-foreground" />
              </li>
            </template>
          </CardContent>
        </Card>
      </section>
      <Card>
        <CardHeader>
          <CardTitle>Recent activity</CardTitle>
          <CardDescription>The latest events from the activity log.</CardDescription>
          <CardAction>
            <Button asChild size="sm" variant="ghost">
              <a href="/activity">All activity</a>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <p id="recent-empty" hidden className="text-sm text-muted-foreground">
            No events recorded yet.
          </p>
          <ul id="recent" className="flex flex-col divide-y text-sm" />
          <template id="recent-row">
            <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span data-evt="" />
              <span data-bot="" className="min-w-0 font-mono text-xs break-all" />
              <time data-time="" className="ml-auto text-xs text-muted-foreground" />
            </li>
          </template>
          <template id="badges">
            <Badge variant="secondary" data-variant="secondary" />
            <Badge variant="destructive" data-variant="destructive" />
          </template>
        </CardContent>
      </Card>
    </>,
    script,
    [dashboardClient],
  );
}
