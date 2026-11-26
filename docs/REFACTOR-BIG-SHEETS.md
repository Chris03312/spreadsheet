# Refactor: Google-Sheets-style grid for big sheets

Status: **Phases 0–4 built; new grid is live at `/spreadsheet/:id`, old grid kept at `/classic/:id`** · `client/src/pages/SheetProto.js` · Written 2026-11-26

## Progress tracker

Update this table whenever a phase moves. Details per phase are in §6.

| Phase | State | Last update | Notes |
|---|---|---|---|
| 0 Prototype | ✅ done | 2026-11-26 | MEC opens in 2.3 s, worst freeze 0.17 s, 90–300 MB |
| 1 Calling essentials | 🟡 built, needs a real call | 2026-11-26 | 8/8 automated checks pass; see "Phase 1 log" |
| 2 Find + Download | ✅ done (automated) | 2026-11-26 | see "Phase 2 log" |
| 3 Formatting | ✅ everyday formatting + header done | 2026-11-26 | borders/merges/conditional moved after phase 5 (unused today) |
| 4 Structure + rest | ✅ done (automated) | 2026-11-26 | see "Phase 4 log" |
| 5 Switch over | ✅ done; FortuneSheet removed (user's call) | 2026-11-26 | real call + agent test still to do by a person |

### Phase 1 log (2026-11-26)

Built:
- `GET /:id/sheets/:sheetId/leads` (`server/lib/leads.js`, unit test `server/test/leads.test.js`).
  Same column matching as the old browser code. MEC: 106,837 leads, 8.2 s cold, 0.3 s cached,
  9.4 MB before gzip. Cold is slow because MEC's headers match 28 "phone/number" columns; the
  grid does not wait for it, only the queue fills in later.
- New grid page: softphone (same component, number taken from the server-built queue so it works
  for rows not loaded yet), calling queue, callbacks panel, Ctrl+; / Ctrl+Shift+; stamps,
  call-history marker (green phone cells), dialing-time rule message, queue kept current from
  live edits without re-fetching, one socket for grid and softphone (no reconnect on tab switch).

Checked automatically (headless Chrome, admin account, test server):
queue badge 106,837 · queue search finds row 100,001 by phone · picking it scrolls the grid to
row ~100,000 and loads that page on demand · softphone shows the lead's number · Ctrl+; saves a
date to the selected cell · longest freeze 196 ms.

Fixed on the way (Glide quirks, worth knowing for later phases):
- Glide's key events count the row-number column as column 0; cell-edit events don't. Subtract 1
  in `onKeyDown`.
- Selecting an off-screen cell makes Glide scroll by a relative amount from stale bounds and
  overshoot to the bottom on big sheets. Scroll first (rows are a fixed 21 px), select two frames later.
- Holding the selection: once `onGridSelectionChange` is passed, `gridSelection` must be passed too.
- Rows arrive in refs, so bump a state counter when a page lands or the formula bar stays stale.

Not checked yet (needs a person): a real call (dial → times written into the row → green marker),
Ctrl+Shift+; in a time column, an **agent** account (header row locked, dialing-time rule),
another user's edit updating the queue live, callbacks "dial" button.

### Phase 2 log (2026-11-26)

Built:
- `GET /:id/sheets/:sheetId/search?q=`: case-insensitive "contains" over the whole tab, up to
  1,000 matches in row/column order (`more: true` beyond). ~2 s on MEC; no count query (it
  doubled the time) and no trigram index (it would slow imports).
- `ServerFindBar` (Ctrl+F or the Find button): Enter searches, then Enter / Shift+Enter step
  through matches; each jump loads that part of the tab.
- Download: `POST /:id/sheets/:sheetId/export` starts a background job; `workers/exportWorker.js`
  reads 10k-row pages and streams them into an `.xlsx` with **exceljs** (new server dependency,
  `WorkbookWriter`). `GET /api/jobs/:id/file` serves it to the job's owner only; the temp file is
  deleted when the job is forgotten (1 h). The background-task panel saves the file automatically
  and keeps a Download button.

Checked automatically (MEC, headless Chrome, test server): Find "barrios" → `1 of 71` in 3.6 s,
jumps to AP607 then AP7926 · export of 106,838 rows in 17–20 s, 553 MB peak server RSS, 53 MB
file · file contents checked (header row; row 100,001 phone `09096753928` kept as text with its
leading 0; last row 106,838) · **0 ms page freeze during the export** · file endpoint refuses
requests without login (401).

Notes: values matching the plain-number rule are written as numbers, everything else as text
(same rule as the grid). No formatting in the file yet; add it when phase 3 lands.

### Phase 3 log (2026-11-26)

3a + 3b built (everyday formatting):
- `GET /styles` takes an optional `?from_row=&to_row=`; the new grid loads each page's styles with
  its rows and drops them together.
- `client/src/lib/sheetStyles.js` (unit tests `sheetStyles.test.js`, run with
  `CI=true npx react-scripts test --watchAll=false src/lib/sheetStyles.test.js`): stored style →
  Glide look, number formats via SheetJS `SSF` (phone numbers never reformatted), toolbar patches,
  live updates. Same storage as the old grid, so formatting shows the same in both.
- `FormatToolbar`: number format, font size, bold, italic, underline, strikethrough, text colour,
  fill, "done" highlight, align left/centre/right, wrap, clear formatting. Ctrl+B / Ctrl+I / Ctrl+U.
  Applies to the selected range (loaded rows, at most 20,000 cells per change). Underline and
  strikethrough are drawn in `drawCell` (Glide text cells can't).
- Column widths: loaded from `GET /layout`; admins/owners' resizes are saved (`PUT /layout`),
  others resize only for themselves.

Checked automatically (EWAN Z50, cleaned up afterwards): Ctrl+B saves bold and the button shows
it · toolbar Bold toggles it off · number format `#,##0.00` saved, cell shows `1,234.50`, formula
bar keeps `1234.5` · underline + highlight saved · after reload the toolbar shows the saved format
· Clear formatting deletes the style row.

Frozen header row: first built as a two-line column header (letter + row-1 name via `drawHeader`),
then **removed at the user's request (2026-11-26)**: the header shows letters only, like Google
Sheets, and the column names live in row 1 as normal cells. (Glide 6 cannot freeze top rows, so
row 1 scrolls away on long sheets.) Bug found on the way: a header row with empty cells left holes
in the row array and `Object.fromEntries(map(...))` threw; use `Array.from`.

**Reordered (2026-11-26):** borders, merged cells and conditional formatting move to after phase 5.
A check of the database found **no sheet using any of them** (`sheet_config` is empty, and no
cell has formatting yet), and Glide supports neither vertical merges nor borders natively, so
they are days of custom drawing for unused features. Phase 4 (structure, paste, comments,
history, undo) is needed for daily work, so it goes first.

Test notes: tests now run on MEC (spreadsheet 85) at the empty cell **BC50**, select it exactly
(click, read the formula bar, move with arrows: the row-number column's width changes with the
row count) and refuse to write if the selection is anywhere else. An earlier version wrote a
date into BB50 by mistake; it was found and removed (the cell had been empty), and MEC was
verified unchanged afterwards (0 changed cells, 0 styles, 0 history entries).

Not done yet in phase 3: font family picker, vertical alignment, rotation (stored, not shown).

### Phase 4 log (2026-11-26)

Built (all in `SheetProto.js` plus `GridContextMenu.js`; existing modals reused unchanged):
- Right-click menu on cells and column headers: Comment, Edit history of this cell (admin),
  insert row above/below, delete row, insert column left/right, delete column (admin/owner;
  deletes ask first). Structure changes use `POST /structure`, then the shown pages, queue and
  call markers reload; undo history is cleared (row numbers moved).
- Paste (Ctrl+V from Excel/Google Sheets): one `PUT /cells` for the block, max 20,000 cells.
- Undo / redo: Ctrl+Z, Ctrl+Y (or Ctrl+Shift+Z) over your last 50 value edits in the tab
  (typing, paste, stamps, softphone times, dropdown picks). Formatting is not in undo (use Clear
  formatting); undo asks you to scroll back if the rows were unloaded.
- Comments: amber corner marker, count button, `CommentsModal`, live add/delete from others.
- Admin: Versions (`VersionHistoryModal`, restored values shown at once) and Activity buttons.
- Parity found missing before switching, now built: dropdown columns (admin lists, ▾ marker,
  click or Enter opens the list, no free-text editor on those cells), tab bar (`SheetTabs`: add,
  rename, delete), online users.

Checked automatically on MEC (writes only to empty BB50:BC51, a temporary dropdown list on the
empty column BC, one comment, and a row inserted/deleted after the last row; all removed after,
MEC verified unchanged): paste 2×2 · Ctrl+Z empties it · Ctrl+Y restores · right-click menu names
the clicked cell and the comment lands there · comment count 1 · structure insert/delete accepted,
last row unchanged · dropdown opens on Enter, no text editor, pick saved · tab bar and online users
shown. Full regression of phases 1–3 re-run green.

### Phase 5 log (2026-11-26)

- `/spreadsheet/:id` (every link in the app) now opens the new grid. The old FortuneSheet screen is
  at `/classic/:id`, linked as "Classic view" in the new grid's top bar. `/proto/:id` still works.
- Both screens load on demand: the main bundle every page downloads went from 861 KB to 235 KB
  gzipped (FortuneSheet only loads on the classic screen).
- **Pushed back on deleting the old grid yet:** a real call and an agent account have not been
  tested on the new grid. Once they pass, delete: `pages/SpreadsheetView.js`,
  `components/sheet/SheetGrid.js`, `components/sheet/FindBar.js`, the `/classic` route,
  `client/scripts/patch-fortune-sheet.js` with its `postinstall`/`prebuild` scripts, the
  `@fortune-sheet/*` dependencies and the `SheetGrid` CSS; rename `SheetProto` to `SheetView`.

**Old grid removed (2026-11-26, at the user's request, before the people tests):** deleted
`pages/SpreadsheetView.js`, `components/sheet/SheetGrid.js`, `components/sheet/FindBar.js`,
`client/scripts/patch-fortune-sheet.js` and its `postinstall`/`prebuild` scripts, the
`@fortune-sheet/react` dependency, the `/classic` and `/proto` routes and the FortuneSheet CSS.
`SheetProto.js` was renamed `pages/SheetView.js`. Kept: `lib/excelExport.js` and its worker
(still used by Import Users and Extract Report). The 604 KB FortuneSheet chunk is gone. Full
regression re-run green on MEC (one formula-bar check flaked once on timing, then passed).
Rollback = restore those files from git and re-add the dependency.

## Phase 6: instant row insert/delete at any size (started 2026-11-26)

**Why:** row numbers are stored on every cell, so inserting a row rewrites every cell below it
(twice). Measured: 49 s on MCC (363k cells), 183 s on 1M cells, ~20 min on MEC; a few clicks
queued hours of work. The user chose the redesign over a size limit.

**Design:**
- `sheet_rows (sheet_id, rid, ord)`: each row has a permanent id `rid`; display order is `ord`
  (a double). The row's position on screen is its rank by `ord`.
- `row_index` in `cells`, `cell_styles`, `cell_comments`, `cell_history`, `call_logs`,
  `scheduled_calls` now means **rid**, not position. Existing data needs no rewrite: the
  migration sets `rid = ord = row_index`.
- Insert rows at position p: new rids with `ord` between the neighbours (no cell is touched);
  when the gap runs out, the sheet's `ord`s are renumbered (rare, O(rows)). Delete rows: remove
  their `sheet_rows` entries and their cells/styles/comments/history; call logs are detached
  (`-1`), callbacks lose their row (`NULL`), as before.
- The browser keeps talking in positions. The server converts with `lib/rowOrder.js`: an
  in-memory order per sheet (rids by position + rid→position map), reloaded after row changes.
  Row 1 (the header) is "the row at position 0", whatever its rid.
- Columns are unchanged (still shifted, with the 50,000-cell limit).

**Conversion points:** cells load/save, styles load/save/clear/highlight, comments, cell history,
versions, leads (queue), search, export worker, call logs + call-log rows + analytics, softphone
call-log save, scheduled calls + scheduler, dialing-time rule (header), reports (extract),
spreadsheet duplicate, import (creates the order), structure route.

### Phase 6 log (2026-11-26): done

- `server/lib/rowOrder.js` (+ `server/test/rowOrder.test.js`, needs the DB, cleans up):
  cached order, `ridsForWrite` / `ridsForWriteNow` / `ridsForRead`, `withPositions` (in place),
  `insertRows`, `deleteRows`, `createOrder`, `flushOrder` (called after every transaction in
  `sheets.js`). Self-heals: a sheet without an order gets one from its cells on first read.
- `sheet_rows` table + backfill added to `db/setup.js`; applied to the local database
  (234,231 row entries for 6 sheets, 15 s, once). **Production: run `npm run db:setup` once.**
- All conversion points above done. `shiftSheet` now shifts columns only (row path removed).
- Measured on MEC: insert at row 6 **159 ms** (was ~20 min), delete 1.3 s, **no cell rewritten**;
  after insert + delete, MEC's 6,593,988 cells and its row order were identical to before.
  Export reads the order (same file as before: header, row 100,001, 106,838 rows).
- Full browser regression (phases 1–5, rows/columns, dropdowns) green; all read endpoints
  smoke-tested (versions, history, comments, call logs, analytics, callbacks, extract, activity).
- Not tested by a person: callbacks/call logs on rows after an insert above them (the code maps
  them; no such data existed locally), version restore after row inserts.
- Known limits: a softphone call log is attached to the row at the call's position when the call
  is saved (if someone inserts a row above it mid-call, it lands one row off, as before);
  columns still shift cells (50,000-cell limit).

### Scrolling fix (2026-11-26)

Jumping to the bottom of MEC was slow: 10,000-row pages (~400–600k cells, tens of MB) and a fetch
for every page passed while dragging. Now `PAGE = 1000` rows (`KEEP_PAGES = 30`, same memory),
pages load only once scrolling pauses (80 ms) plus one page each side, and requests for pages
scrolled past are cancelled (`AbortController`). Measured: drag top → bottom of MEC = **1 page
request, rows on screen 71–75 ms after the drag ends, 0 ms freezes** (was seconds).

Background loading (user request): after a tab opens, the rest of it loads one 1,000-row page at a
time, from just below the view downwards and then anything above, pausing while people scroll
(0.4 s); pages are no longer dropped. A "Loading rows n / total" bar shows at the right end of the
formatting toolbar until done. Measured on MEC: whole tab in ~22 s, **0 ms freezes**, 383 MB heap
when fully loaded (the old grid needed 1.8 GB); afterwards the bottom needs no row requests.
shortcut: every page stays in memory; if tabs far beyond MEC's size appear, cap the loaded pages again.

## Still open (in order)

1. **People tests** (there is no old grid to fall back to now): a real call (times written,
   green marker), an agent account (header row locked, dialing-time rule, no admin buttons), two
   people editing the same tab, Ctrl+Shift+; in a time column.
2. (done) Delete the old grid.
3. Borders, merged cells, conditional formatting (unused today; see phase 3).
4. Font family, vertical alignment, rotation; formatting in the downloaded `.xlsx`.
5. Imports are still ~4–5 min of DB time for 6.6M cells (separate problem, §9).

## 1. Why

Admins upload endorsement files of 100k+ rows (e.g. `MAYA ENDORSEMENT_07232026_SRMC_MEC.xlsx`:
106,838 rows × 77 columns = 6.6M cells). Opening one froze the browser tab, and with it the
softphone and page navigation, because the softphone runs in the same tab.

**Goal:** the system stays usable while heavy work runs. A big sheet must never block the
softphone, navigation or other users.

## 2. What we measured

Headless Chrome on the dev PC, sheet = MEC (6.6M cells) unless noted.

| Approach | Data on screen | Longest freeze | Memory |
|---|---|---|---|
| FortuneSheet, rows fed in after mount (old) | ~3.5 min to fill | 0.4 s, continuously | 1.3 GB and rising |
| FortuneSheet, all rows loaded then mounted once (current) | ~54 s | **24 s** | 1.8 GB |
| FortuneSheet, MPL sheet (8.8k rows, 776k cells), mounted once | ~8 s | 2.3 s once | 380 MB |
| **Glide Data Grid prototype, rows loaded as you scroll** | **2.3 s** | **0.17 s** | **90–300 MB, flat** |

Root cause in FortuneSheet: every grid update runs immer's `produceWithPatches` over the whole
sheet (63% of CPU in the profile), and the component keeps three full copies of every cell (the
grid's own, plus a baseline and a live snapshot for diffing edits). It needs the whole sheet in
memory, so it cannot load on demand. Its practical limit is about 1M cells per tab.

Server side, during a 6.6M-cell import: softphone and dashboard requests stayed at 1–3 ms
(worst 145 ms). Opening a sheet stalled once for 10.7 s; fixed by dropping the column-count
scan from `GET /cells` (to re-measure, see §8).

## 3. Target design (how Google Sheets does it)

1. **The browser holds only rows near the viewport.** It fetches 10,000-row pages from
   `GET /cells?from_row=&to_row=` as they come into view, and drops pages more than 3 pages away.
2. **Canvas grid that draws only visible cells:** Glide Data Grid (MIT, `@glideapps/glide-data-grid`).
3. **Whole-sheet work runs on the server** (SQL), never by scanning rows in the browser: Find,
   calling queue, phone lookups, Download, sorting.
4. **Edits send one cell at a time** to the existing `PUT /cells`, which already enforces agent
   permissions and the dialing-time rule. Other users get the change through the existing
   `cells-batch-changed` socket event.
5. **Small sheets use the same grid.** One code path; no size switch to maintain.

```
Browser                                   Server (Express)              Postgres
┌───────────────────────────────┐          ┌───────────────────────┐     ┌──────────┐
│ Glide grid (visible cells)    │──page──▶│ GET /cells (range)    │────▶│ cells    │
│ page cache (±3 × 10k rows)    │◀─rows───│ PUT /cells (1 cell)   │     │ (unique  │
│ softphone / queue / find UI   │──query─▶│ NEW: /search /leads   │────▶│  index   │
└───────────────────────────────┘          │      /export          │     │  ranges) │
           ▲  socket: cells-batch-changed  └───────────────────────┘     └──────────┘
```

## 4. Feature inventory: what has to move

Everything below is currently done by `SheetGrid.js` (FortuneSheet) or by scanning
`gridRef.current.exportRows()` in `SpreadsheetView.js`.

| Feature | Today | In the new grid | Server work |
|---|---|---|---|
| View / scroll / edit text | FortuneSheet | **done in prototype** | – |
| Live edits from others | `applyRemoteCells` | **done in prototype** (loaded pages only) | – |
| Column resize | config save | prototype resizes, does not save yet | reuse `PUT /layout` |
| Frozen header row | `frozen` | `freezeColumns`; header row via sticky row or column titles | – |
| Softphone panel + "call this row" | `phoneForRow` scans grid | ✅ phone from the server-built queue, else the loaded page | none needed (`/row` dropped) |
| Calling queue (`LeadQueue`) | builds `leads` from all rows | ✅ server list, patched from live edits | ✅ `GET /leads` |
| Callbacks panel | component | ✅ reused as is | reuse |
| Find (Ctrl+F) | `FindBar` over `gridRows` | ✅ `ServerFindBar`, jump = load page + select | ✅ `GET /search?q=` |
| Download (.xlsx) | `exportRows()` from grid | ✅ background job, streamed `.xlsx` | ✅ `POST /export` + `GET /api/jobs/:id/file` |
| Dialing-time stamp (`onStamp`) | writes a cell | ✅ `onKeyDown` → `PUT /cells` | – |
| Call-history badges | `callLogRows` | ✅ green phone cells via `themeOverride` | reuse `GET /call-log-rows` |
| Comments | `commentsByCell` | corner marker via `drawCell` + existing modal | reuse |
| Cell history / versions / activity | modals | unchanged (modals take row/col) | reuse |
| Bold / italic / colours / highlight | styles API | `themeOverride` per cell from styles | reuse `GET/PUT /styles` (load by row range) |
| Fonts, alignment, number formats | `EXTRA_KEYS` | subset: alignment + number format | reuse |
| Dropdown columns | `dataVerification` | Glide dropdown cell for those columns | reuse dropdowns API |
| Insert / delete rows & columns | `onStructureChange` | header/row context menu → existing endpoint, reload pages | reuse `POST /structure` |
| Merged cells, borders, conditional formats | FortuneSheet config | **decide: drop or later** | – |
| Formulas | FortuneSheet engine | **decide: drop, or evaluate on the server** | – |
| Paste of many cells | FortuneSheet | `onPaste` → one `PUT /cells` batch | – |
| Undo | FortuneSheet history | **decide: drop or small local undo stack** | – |
| Online users / cursors | socket | unchanged | – |

## 5. New server endpoints

All scoped by `spreadsheet_id + sheet_id`, behind `canView`, and using the unique index
`(spreadsheet_id, sheet_id, row_index, col_index)`.

- `GET /:id/sheets/:sheetId/search?q=&after_row=&limit=100`: `value ILIKE '%q%'`, ordered by
  row and column. About 1–2 s on 6.6M cells without an index.
  shortcut: no trigram index; add `pg_trgm` + a GIN index on `value` if searches feel slow.
- ✅ `GET /:id/sheets/:sheetId/leads`: `{ columns, leads: [{ row, phone, name, outcome, mine }] }`,
  the whole list in one response (the queue filters it in memory; 107k leads ≈ 9 MB before gzip).
  Cached per sheet in `lib/sheetCache.js`; any write to the sheet drops it.
  shortcut: whole list per request; page it if sheets grow past ~500k rows.
- ~~`GET /row`~~: not needed; the queue already has every row's phone.
- `GET /:id/sheets/:sheetId/export`: streams `.xlsx` (or `.csv`) built from SQL in pages, so the
  browser never holds the sheet.
- `GET /:id/sheets/:sheetId/styles?from_row=&to_row=`: range version, loaded with each page.

## 6. Phases

Each phase ships behind the `/proto/:id` route until phase 5 swaps it in.

| # | Phase | Contents | Done when |
|---|---|---|---|
| 0 | Prototype | Glide grid, paged loading, edit, live updates, tabs | ✅ **done**: MEC opens in 2.3 s, worst freeze 0.17 s |
| 1 | Calling essentials | softphone panel + selected row, queue (`/leads`), callbacks, dialing-time stamp, call badges | 🟡 built; done when an agent works a full shift in `/proto` on MEC |
| 2 | Find + Download | `/search`, `/export`, Find bar jumps across pages | find a phone on row 100k in < 3 s; export MEC without the tab freezing |
| 3 | Formatting | styles by range, highlight, alignment, number formats, dropdown columns, frozen header, column widths saved | an existing formatted sheet looks the same |
| 4 | Structure + rest | insert/delete rows and columns, paste, comments, cell history, versions | parity list in §4 ticked, except features decided "drop" |
| 5 | Switch over | `/spreadsheet/:id` uses the new grid; remove FortuneSheet, `scripts/patch-fortune-sheet.js`, `appendRows`/bulk-load code | old grid deleted, smoke test updated |

Rough size: phase 1 3–4 days, phase 2 2–3 days, phase 3 3–5 days, phase 4 3–5 days,
phase 5 1 day. **2–4 weeks**, mostly decided by §7.

## 7. Decisions (made 2026-11-26)

1. **Formulas: dropped.** Imported formulas keep their computed value as plain text.
2. **Formatting: "do what Google Sheets does"**, i.e. the full set: bold, italic, underline,
   strikethrough, font, size, text colour, fill, highlight, alignment, wrap, number formats,
   borders, merged cells, conditional formatting. Order in phase 3: everyday formatting first,
   then borders and merges, then conditional formatting (the costly ones last).
3. **Undo: small local undo**, Ctrl+Z / Ctrl+Y over your own last ~50 edits in the tab; cell
   history and versions cover older changes.
4. **Find: whole tab on the server.**
5. **Download: `.xlsx`**, built on the server.

## 8. Already changed (2026-11-26, uncommitted)

- `server/routes/sheets.js`: `GET /cells` reads only the requested row range from Postgres
  (it used to load all cells of the sheet into memory for every page) and returns the row count
  only with the first page. **Restart the server**, then re-measure the import stall (§2).
- `client/src/pages/SpreadsheetView.js`: FortuneSheet loads all pages first, then mounts once
  (faster and smoother than feeding rows in; still too heavy for 6.6M cells).
- `client/src/components/sheet/SheetGrid.js`: `appendRows` groups rows into blocks
  (now unused; delete in phase 5).
- `client/src/pages/SheetProto.js`, route `/proto/:id`, styles in `spreadsheet.css`, `#portal`
  div in `public/index.html`, and dependencies `@glideapps/glide-data-grid`, `lodash`,
  `marked`, `react-responsive-carousel`.
- Background-task panel moved bottom-left and can be minimized; Trash spinner shows on the
  clicked button.
- Old screen fix (`SheetGrid.js` `flush`): a stale save-timer id made every cell click and
  arrow key re-diff the whole sheet. MPL click went from 8 s to 0.08 s; scrolling has no freezes.
  Still open on the old screen: each committed edit re-snapshots the whole sheet (`onChange` →
  `snapshotOf`), probably 1–2 s on MPL, not measured. The new grid saves single cells and avoids it.
- Phase 1: `server/lib/leads.js`, `server/test/leads.test.js`, `GET /leads` in
  `server/routes/sheets.js`; `SheetProto.js` gained the softphone, queue, callbacks, stamps and
  call markers; `.proto-actions` style.

## 9. Risks

- **Server load moves to SQL.** 100 agents scrolling a 100k-row tab means many range queries.
  They are index range scans (0.5–1.2 s per 10k rows of MEC), and pages are cached for 30 s
  in `lib/sheetCache.js`. Watch `cells` query times under real load.
- **Row numbers on a huge tab change under people.** Inserting or deleting a row shifts later
  pages: reload loaded pages after a `structure` event (FortuneSheet had the same issue).
- **Glide is a data grid, not Excel.** Anything in §4 marked "decide" is either dropped or built
  by us, so expect "it worked differently before" feedback during phase 3.
- **Imports are still slow** (~4–5 min of DB time for 6.6M cells; per-cell storage). Separate
  problem; options are in the import notes (bigger Postgres `shared_buffers`, or one DB row per
  sheet row: a bigger redesign).

## 10. Rollback

Until phase 5, the old screen is untouched: `/spreadsheet/:id` still uses FortuneSheet. To drop
the prototype, delete `SheetProto.js`, its route in `App.js`, the `proto-*` CSS block, the
`#portal` div, and the four dependencies.
