# ModelXpert UI style guide ("Signal")

The reference design is `design/modelxpert-redesign.html`. Every screen in `apps/web` should look like it belongs to that prototype. Use the shared components in `apps/web/components/ui.tsx` instead of hand-rolled markup.

## Tokens (Tailwind classes, theme-aware)
- **Surfaces:**
  - `bg-bg` (page)
  - `bg-bg-elev` (code blocks, modals)
  - `bg-panel` (cards)
  - `bg-panel-2` (tiles inside cards, hovers)
  - `bg-panel-3` (meter tracks)
- **Text:**
  - `text-text`
  - `text-text-2` (secondary copy)
  - `text-muted` (hints, labels)
- **Borders:** `border` (default colour), `border-border-strong` (hover/emphasis).
- **Accent:** `bg-accent` / `text-accent` / `bg-accent-soft`. Use the solid accent only for primary actions and the single "on" state of navigation.
- **Evidence colours:** `good` / `warn` / `bad` / `info` and their `-soft` backgrounds. Only use them for meaning (winner, caution, failure, informational), never for decoration.
- **Fonts:**
  - Geist for everything.
  - `mono` for identifiers (ids, keys, flag names, model ids, event names) and aligned numbers.
  - Numbers in tables and KPIs use tabular figures (`tabular`).

## Radii and spacing
- **Radii:**
  - Cards: `rounded-[14px]`.
  - Tiles and code blocks inside cards: `rounded-[12px]`.
  - Inputs and buttons: `rounded-[9px]`.
  - Pills: `rounded-full`.
  - Hero and verdict banners and modals: `rounded-[20px]`.
- **Card padding:** `p-5` (header `px-5 pt-4`, body `px-5 pt-3 pb-4`). Grids use `gap-4`, and sections are separated by `mt-4` or `space-y-4`.
- **Page titles** come from `PageHeader` (26 px, tight tracking). It renders the section eyebrow automatically (icon and section name, in accent). Don't render other titles at that size.

## Components to use
| Need | Use | Don't |
|---|---|---|
| Page title, description, actions | `PageHeader` | a custom `<h1>` |
| Group of content | `Card title subtitle actions` | `div.rounded-lg.border.p-3` wrappers |
| Headline numbers | `KpiCard` (label, value, delta with deltaTone, foot, spark=real series) | `Stat` with long hints, or plain divs |
| Mutually exclusive view switch (period, mode, tab-like filters) | `Segmented` | custom `inline-flex rounded-lg border` buttons with a solid accent active state |
| Filter set with counts | `Chips` | custom toggle buttons |
| Notice, warning, explanation banner | `Callout tone="info\|warn\|bad\|good\|accent"` | ad-hoc `bg-info-soft p-3` divs |
| Row or tile inside a card (list item, checklist row, version, selectable option) | `Tile` (with `href` or `onClick`, `active`) | `rounded-lg border p-3` |
| Leading square icon | `IconTile icon={...} tone=...` | ad-hoc coloured squares |
| Small group heading inside a card | `SectionLabel` | `text-xs uppercase` one-offs |
| Status | `StatusBadge` / `Badge tone dot` | coloured text |
| Progress or ratio | `Bar` (meter) | custom bars |
| Data table | `Table` + `Td` (uppercase muted headers, hover rows) | raw `<table>` (except a few tightly scoped mini tables) |
| Code, prompt or JSON | `Code` | `pre` with ad-hoc styles |
| Tabs | `Tabs` | custom underline tabs |
| Keyboard hint | `Kbd` | |

## Layout patterns from the prototype
- **Detail pages:**
  1. A hero card (`rounded-[20px]`, subtle accent gradient: `style={{background:"linear-gradient(135deg, color-mix(in srgb, var(--accent) 10%, var(--panel)), var(--panel) 55%)"}}`) with badges, title, a key-facts row (`text-[12.5px] text-muted` with `<b className="font-medium text-text-2">`), and actions top-right.
  2. Below it, a verdict or status banner, then cards.
- **List pages:** `PageHeader`, then a filter row (`Chips` left, search input right with a leading search icon), then a `Table` inside the page.
- **Dashboards:** a `KpiCard` row (`grid gap-4 sm:grid-cols-2 xl:grid-cols-4`), then a main grid `xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]`.
- **Empty states:** `Empty` with one clear action. **Loading:** `Spinner`. **Errors:** `ErrorBox`.
- Hover states on interactive tiles and rows; focus-visible rings come from globals.
- Mobile: no horizontal page scroll. Wide tables scroll inside `Table`. Grids collapse to one column.

## Rules that must not change
- **Never** invent numbers. Every value comes from the API.
- **Never** show unknown cost as $0 ("unknown" stays "unknown").
- Keep every honesty label and explanation that's already there (for example "paired comparison, not sent to Flagsmith", "recommendation only, needs approval").
- Don't change data fetching, API calls, permissions or behaviour. This is a visual alignment only.
