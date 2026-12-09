# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People creating and ranking ordered lists, including anonymous visitors and people
opening shared lists. Mostly fans ranking favorites (songs, members, games) and
people making casual personal decisions, often on a phone. Misorter began as a
tool for a streamer.

## Product Purpose

Help people build a list and rank its items through comparisons. Import and export
let people move their input lists without requiring an account or a share link.

## Positioning

- Ranks by pairwise battles, with ties ("Both") and "No opinion", so a long list
  ends up properly ordered without dragging items around by hand.
- Instant and anonymous: paste or type a list and start ranking with no account.
- Shareable and portable: every started list gets a share link, trending lists
  can be discovered, and lists (with sort progress) import and export without an
  account.
- Twitch polls, which let a streamer's chat vote on a battle, are an extra
  feature, not the core of the product.

## Operating Context

- Lists are drafted locally; Start creates a share link. Sort progress, undo/redo
  and history are saved on the device only.
- Signing in with Twitch is only needed for polls. Admins sign in through
  Cloudflare Access at `/admin`.
- Runs on Cloudflare Workers, D1 and KV; it works offline once loaded, except for
  creating share links.

## Capabilities and Constraints

- Lists hold 2–1,000 items (1–1,000 when importing or exporting). Titles are at
  most 255 code points and items at most 2,000.
- Import reads plain text, CSV and Misorter JSON, up to 1 MiB. Export writes
  Misorter JSON (with sort progress when there is some), CSV or TXT. Exports keep
  the input order, never the ranking.
- Results can be downloaded as a PNG.

## Brand Personality

Straightforward, friendly, compact. Preserve the established Misorter interface.

## Anti-references

Avoid marketing-style UI and visual redesigns within existing product workflows.

## Evidence on Hand

- Real user-made lists (the trending lists), usable as examples.
- Usage analytics and visit counts; there are no public numbers to quote.
- A curated sample file: `public/examples/twice-this-is-for.misorter.json`.
- There are no testimonials, reviews, press mentions or user counts. Do not
  invent any.

## Design Principles

- Keep the next action clear.
- Preserve user content and make errors repairable.
- Keep local draft work independent of sharing and persistence.
- Follow existing components and light/dark themes.

## Accessibility & Inclusion

Provide accessible control names, announced errors, keyboard navigation, managed
dialog focus, and mobile-friendly bounded previews.
