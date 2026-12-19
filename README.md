# Tables — global plugin for Thymer

Thymer has no editable table block yet. This plugin keeps tables as plain text inside a code block and redraws the grid for you:

```
+------+---------+--------------+
| Nome | Stato   | Note         |
+------+---------+--------------+
| Alfa | ok      | prima riga   |
+------+---------+--------------+
```

Edit the text loosely (add a line like `| Gamma | ok | boh`, make a cell longer, break the borders): the whole grid is redrawn as soon as the cursor leaves the cell.

## Keys

Inside a table row:

- **Tab** / **Shift+Tab**: go to the next / previous cell. Tab in the last cell adds a row.
- **Shift+Enter**: break the line inside the cell. The text after the cursor goes to a new line of the same cell.
- Leaving a cell in any way (Tab, arrows, click) redraws the table.

## Multi-line cells

The text lines between two borders are one row of the table, so a cell can hold several lines:

```
+------+---------+
| Alfa | first   |
|      | second  |
+------+---------+
```

A line that is empty in every cell disappears when the cursor leaves it. To add a row by hand, type it below the last border (`| Gamma | ok`): a line typed right under another text line joins that row instead.

## Commands

All in the Command Palette (Ctrl/Cmd+P), with the cursor inside the table:

- **Table: New**: inserts an empty 3×3 table below the cursor line.
- **Table: Align**: redraws the table under the cursor. Markdown tables (`| a | b |` with a `| --- | --- |` line) are understood too; lines outside a code block are moved into a new one.
- **Table: Add row**: adds an empty row below the cursor row.
- **Table: Add column**: adds an empty column to the right of the cursor column.
- **Table: Delete row** / **Table: Delete column**: removes the row or column under the cursor.
- **Table: From selection**: turns the selected lines into a table. Cells are split on `|`, tabs, `;` or `,` (the first of these found in the selection).

## Limits

- Cells are plain text: no formatting, links or references inside a table.
- A `|` inside a cell is read as a column separator.
- The cursor is moved by sending the editor a synthetic click, because the SDK cannot place it. If a Thymer update breaks that, Tab stops moving the cursor; the commands keep working.
- When the cursor column cannot be worked out, **Add column** adds at the end and **Delete column** removes the last one.

## Installation from URL

As a workspace administrator: **Plugins → Add plugin → Install from URL** and paste:

```
https://github.com/han-rucan/thymer-plugin-tables
```

## Manual installation

1. In Thymer: Command Palette → **Plugins** → **Add Plugin** → **Create a Plugin** (global plugin).
2. In **Custom Code**, delete the whole template that is already there (`class Plugin … onLoad() { … }`) and paste `plugin.js` in its place. Do not paste it inside `onLoad()`. Then paste `plugin.json` into **Configuration** and choose **Preview → Save**.

## Tests

```bash
node --test
```

They cover the pure logic (parsing, drawing, row and column changes). Reading the cursor and the selection depends on Thymer's DOM, because the SDK has no API for them: test those in the app.

## License

MIT, see [LICENSE](LICENSE).
