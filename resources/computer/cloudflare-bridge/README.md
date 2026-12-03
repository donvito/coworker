# Coworker computer bridge for Cloudflare Sandboxes

Cloudflare sandboxes have no public API: they are reachable only through a
Worker in your own account. This Worker runs the Coworker desktop image as a
container and lets the Coworker app control it.

Requirements: a Workers Paid plan, Node.js, and Docker running locally (the
image is built on your machine when you deploy).

```sh
cd cloudflare-bridge
npm install
npx wrangler deploy
npx wrangler secret put BRIDGE_TOKEN   # choose a long random value
```

In Coworker, open Settings → Computer, choose Cloudflare Sandboxes, and enter
the Worker URL and the same token.

Notes

- Stopping the computer saves its filesystem as a container snapshot (public
  beta, kept for 30 days after last use). Running programs are not kept.
- The container stops itself after 30 minutes without requests.
- `npx wrangler dev` runs the same bridge against local Docker; put
  `BRIDGE_TOKEN=...` in a `.dev.vars` file first.
