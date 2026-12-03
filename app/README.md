# Action Diagram Builder

Builds table-style action diagrams for recipes, like the banana nut bread reference in `References/`.
Plain HTML, CSS and JavaScript. No install and no build step.

## Run it

The sample recipes are JSON files that the page loads with `fetch`, and browsers block that when a page is opened by double-click. Start the small local server instead:

```
powershell -ExecutionPolicy Bypass -File app/serve.ps1
```

This opens `http://localhost:8080/`. To share the app, upload the `app` folder to any static host.
If you do open `index.html` directly, the app still works. Use **Import JSON** to load recipes from the `samples` folder.

Recipes you edit are saved in the browser's local storage. Use **Export JSON** to keep a file copy
or move a recipe to another browser.

## How the sheet works

A recipe is a sheet, edited like a spreadsheet:

- Each **row** is an ingredient. Each **column** is a step, read left to right.
- Hover an ingredient name and a **+** appears on its nearer edge; click it to insert an ingredient there. Hover a step's time header for the same between steps. A new step joins the section of the step you hovered, so at a section edge the side you hover decides. Click the **×** in a hovered ingredient or step header to delete it, with Undo in the message that follows.
- "+ Add ingredient" below the sheet and the **+** column on its right add at the end, which is how an empty sheet starts. The right-click menu also inserts above, below, left or right, for keyboard users.
- A cell holds the action for that ingredient in that step, such as "thinly slice". A blank cell means the ingredient is waiting.
- **Merge** joins cells down one step when ingredients come together, such as "combine" over four rows. Merging only goes down a column, never across. **Split** undoes a merge and keeps the text in the top cell.
- **Sections** group neighbouring steps. A new recipe starts with Prep and Cook, one empty step each; rename, join or delete them as needed. You decide where each section starts with **New section**, and you name it by clicking its band. A section is simply a run of steps, so sections never overlap.
- Each step has a **time** in the header under its section. A bare number means minutes. Section and recipe totals add up the step times.
- Setup notes, such as "Preheat oven", sit above the sheet. Edit one in place by clicking it, hover it and click **×** to delete it, and use the empty dashed **+** box at the end to add another. Emptying a note deletes it.
- The recipe **name** and **servings** are edited in place too, at the top of the sheet. Enter saves and Escape puts the old text back. There is no separate details panel.
- The **moon / sun button** at the right of the top bar switches between the light and dark theme. The app remembers the choice, and follows your system setting until you make one. Printing is always light.

Inserting a row inside a merged cell grows that cell, as in a spreadsheet.

**Empty cells are never merged.** A merge needs at least one action to merge into, so merging cells that are all empty is refused. Clearing or emptying a merged cell splits it back into single cells.

To move a cell to an empty area, drag the grip in the corner of a filled cell (it appears on hover) onto empty cells, in the same step or another one. The cell keeps its merge height, so a 3-row cell needs 3 empty rows under the pointer. The area shows green when the drop works and red when it does not. Nothing changes until you let go, Escape cancels, and the move is one undo step. A cell can also slide a short way over its own old place.

**Undo** and **Redo** sit at the left of the toolbar above the sheet (Ctrl + Z and Ctrl + Y also work).

**Removing and merging sections.** Hover a section name and click **×** to remove the section. Its steps are not deleted: the section on its left inherits them (the first section hands them to the one after it). Right-click a section name for **Merge with previous section** and **Merge with next section**. Merging joins two sections into one and the left one keeps its title.

To move an ingredient, drag it by the grip on the left of its name. At the edge of a merged cell the move goes in small stages: a short drag (about 12 px) takes the ingredient out of that merged cell, or into the one it meets, while it stays in place; dragging further moves it. Dragging back retraces the stages, Escape cancels, and the whole drag is one undo step. Alt + Up/Down does the same from the keyboard, one stage per press. So you choose whether it stays within a step or leaves it. An ingredient with its own action in a step cannot join a merged cell in that step; clear the action first.

### View mode

The **Edit / View** switch in the top bar changes how the sheet is shown. View mode is read-only and hides every editing control. It shows only the filled action cells, as tiles, with no lines around empty cells. Ingredients that enter the recipe together, meaning their first action is the same merged cell, sit close together with a light tint in that step's section colour. An ingredient with an action of its own is a group of one, with the same tint. Each one still has its own row, and a gap separates the groups. Soft lanes show where things go next. A lane runs from each ingredient or group to the step where it is added, and from every action cell to the next step that uses its result, such as the sliced onion flowing into the simmer. Lanes cross the empty cells in between, are thin strips centred on what they carry, and shift from the source's section colour to the target's. Ingredients added in a section named Prep get no lane, and cells that already touch need none. The app remembers the mode, and printing always uses view mode.

### Keyboard

| Keys | Action |
|---|---|
| Arrows, Tab, Home, End | Move |
| Shift + Up or Down | Select more cells in the step |
| Enter or F2, or start typing | Edit the cell. Enter saves and moves down, Escape cancels |
| Ctrl + M | Merge, or split a merged cell |
| Alt + Up or Down | Move the ingredient (keyboard alternative to dragging) |
| Alt + Left or Right | Move the step. At a section edge it crosses into the next section |
| Delete | Clear cells |
| Shift + F10 | Open the menu |
| Ctrl + Z, Ctrl + Y | Undo, redo |

## Recipe file format

```json
{
  "name": "Banana Nut Bread",
  "servings": 10,
  "setup": ["Preheat oven to 350°F (170°C)"],
  "ingredients": ["2 ripe bananas", "6 Tbs. butter", "1 cup flour"],
  "sections": [
    {
      "name": "Prep",
      "steps": [
        { "time": "", "cells": ["mash", "melt", ""] },
        { "time": "", "cells": [{ "text": "fold", "rows": 3 }] }
      ]
    },
    {
      "name": "Cook",
      "steps": [
        { "time": "55 min", "cells": [{ "text": "bake 350°F", "rows": 3 }] }
      ]
    }
  ]
}
```

A step's `cells` run top to bottom. A plain string is one cell. `{ "text": ..., "rows": n }` is a cell merged over n rows.
Files from the earlier tree version (with a `"tree"` list) still import and are converted to a sheet. So are recipes that version saved in the browser.

## Files

| File | Purpose |
|---|---|
| `js/grid.js` | Sheet model: rows, steps, merge, split, sections, times, import and export. No DOM code. |
| `js/app.js` | Sheet editor UI, keyboard, menus, history, storage. |
| `js/legacy/` | The earlier tree model and layout. Used only to convert old files. |
| `samples/*.json` | Chicken Massaman and Butter Chicken. `index.json` lists which files load on first run, in order. |
| `serve.ps1` | Local web server for the app folder. |
| `tests/grid.test.html` | Sheet model checks, including conversion of old files. |
| `tests/app.test.html` | Clicks and types through the real page. |

## Run the tests

Open each test page through the local server. Over `file://`, start Edge
or Chrome with `--allow-file-access-from-files` so the pages can read the JSON files.
The page prints `ALL PASSED` when everything works.
