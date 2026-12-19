/**
 * Tables — global Thymer plugin.
 *
 * Thymer has no editable table block yet, so this plugin keeps tables as plain
 * text inside a code block, drawn with +---+ borders (the same shape Thymer
 * itself produces when an HTML table is pasted):
 *
 *   +------+---------+
 *   | Name | Status  |
 *   +------+---------+
 *   | Alfa | ok      |
 *   +------+---------+
 *
 * You edit the text loosely (type `| a | b | c` on a new line, make a cell
 * longer, break the borders) and the grid is redrawn as soon as the caret
 * leaves the cell. Tab and Shift+Tab move to the next and previous cell; Tab in
 * the last cell adds a row. Shift+Enter breaks the line inside a cell: the text
 * lines between two borders are one row of the table.
 *
 *   +------+-----------+
 *   | Alfa | first     |
 *   |      | second    |
 *   +------+-----------+
 *
 * Command Palette commands:
 *   - "Table: New"            → empty 3×3 table below the caret line
 *   - "Table: Align"          → redraw the table under the caret
 *   - "Table: Add row"        → empty row below the caret row
 *   - "Table: Add column"     → empty column right of the caret column
 *   - "Table: Delete row"     → remove the caret row
 *   - "Table: Delete column"  → remove the caret column
 *   - "Table: From selection" → selected lines (CSV, tabs, `|`) become a table
 *
 * The SDK has no API for the caret or the selection, so both are read from the
 * DOM: every line is a `.listitem[data-guid]`, the caret line carries
 * `.listitem-with-caret`, the caret is a `.listview-caret-self` element and a
 * selection is drawn as `.text-selection-self .text-selection` rectangles.
 * Opening the Command Palette moves focus away from the editor, so the last
 * caret and selection seen in the editor are remembered. There is no API to
 * place the caret either: it is moved by sending the editor a synthetic click
 * (pointer + mouse events) on the character it should land on.
 *
 * Paste this file into Custom Code as-is (no `export`, no build step needed).
 */

const LISTITEM_SELECTOR = '.listitem[data-guid]';
const CARET_LINE_SELECTOR = '.listitem.listitem-with-caret[data-guid]';
const CARET_SELECTOR = '.listview-caret-self';
const CODE_BLOCK_SELECTOR = '.block-codelang';
const SELECTION_HIGHLIGHT_SELECTOR = '.text-selection-self .text-selection';
const STASH_MAX_AGE_MS = 5 * 60 * 1000;
const MIN_COL_WIDTH = 3;
const RENDER_WAIT_MS = 800;

// ---------------------------------------------------------------------------
// Pure logic (no DOM, no Thymer API) — covered by tables.test.mjs
// ---------------------------------------------------------------------------

/** Number of characters as the user counts them (an emoji is one, not two). */
function textWidth(s) {
	return Array.from(s).length;
}

/** Width of a cell: its longest line. */
function cellWidth(cell) {
	return Math.max(...cell.split('\n').map(textWidth));
}

/** How many lines a row takes: those of its tallest cell. */
function rowHeight(row) {
	return Math.max(1, ...row.map((cell) => cell.split('\n').length));
}

/** `+----+----+` borders and markdown `| --- | --- |` separators. */
function isBorderLine(line) {
	const t = line.trim();
	if (/^\+[-=+]+$/.test(t)) return true;
	return /^\|?(\s*:?-{3,}:?\s*\|)*\s*:?-{3,}:?\s*\|?$/.test(t) && t.includes('|');
}

/** A line holding cells: starts with `|`. */
function isRowLine(line) {
	return line.trim().startsWith('|') && !isBorderLine(line);
}

function isTableLine(line) {
	return isBorderLine(line) || isRowLine(line);
}

/**
 * Cells of a `| a | b |` line, trimmed. The closing `|` is optional.
 * @param {string} line
 * @returns {string[]}
 */
function parseRow(line) {
	let t = line.trim();
	if (t.startsWith('|')) t = t.slice(1);
	if (t.endsWith('|')) t = t.slice(0, -1);
	return t.split('|').map((c) => c.trim());
}

/**
 * Make every row as long as the longest one.
 * @param {string[][]} rows
 * @returns {string[][]}
 */
function normalizeRows(rows) {
	const cols = Math.max(1, ...rows.map((r) => r.length));
	return rows.map((r) => r.concat(Array(cols - r.length).fill('')));
}

/**
 * Read a table from its lines.
 *
 * In a drawn table (one with +---+ borders) the lines between two borders are
 * one row, and each of them adds a line to its cells (joined with "\n"). In a
 * table without such borders (markdown, loose lines) every line is a row.
 * Lines that are empty in every cell are dropped, except the one at `keep`
 * (the caret line), so an emptied line disappears once the caret leaves it.
 *
 * `where[i]` tells where line i went: its row and, for a text line, which
 * line of the row (`sub`). A border belongs to the row above it (-1 for the
 * top one) and has `sub` null.
 *
 * @param {string[]} lines
 * @param {number} [keep]
 * @returns {{rows: string[][], where: {row: number, sub: number|null}[]}}
 */
function readTable(lines, keep = -1) {
	const drawn = lines.some((l) => /^\+[-=+]+$/.test(l.trim()));
	/** @type {{cells: string[], index: number}[][]} */
	const groups = [];
	const where = lines.map(() => ({ row: -1, sub: /** @type {number|null} */ (null) }));
	let open = false;
	lines.forEach((line, index) => {
		if (!isRowLine(line)) {
			open = false;
			where[index].row = groups.length - 1;
			return;
		}
		if (!open || !drawn) groups.push([]);
		open = true;
		groups[groups.length - 1].push({ cells: parseRow(line), index });
	});

	const rows = groups.map((group, row) => {
		const full = group.filter((l) => l.index === keep || l.cells.some((c) => c !== ''));
		const kept = full.length ? full : [group[0]];
		let sub = 0;
		for (const l of group) {
			if (kept.includes(l)) sub = kept.indexOf(l);
			where[l.index] = { row, sub };
		}
		const cols = Math.max(...kept.map((l) => l.cells.length));
		return Array.from({ length: cols }, (_, c) => {
			const cellLines = kept.map((l) => l.cells[c] || '');
			// Keep the cell as tall as the caret line needs, but no taller than its text.
			let height = cellLines.length;
			while (height > 1 && cellLines[height - 1] === '' && kept[height - 1].index !== keep) height--;
			return cellLines.slice(0, height).join('\n');
		});
	});
	return { rows: normalizeRows(rows), where };
}

/**
 * Rows of a table from its lines.
 * @param {string[]} lines
 * @returns {string[][]}
 */
function parseTable(lines) {
	return readTable(lines).rows;
}

/**
 * Lines of the drawn table: a border above, between and below all rows. A row
 * is as tall as its tallest cell.
 * @param {string[][]} rows
 * @returns {string[]}
 */
function formatTable(rows) {
	const norm = normalizeRows(rows.length ? rows : [['']]);
	const widths = norm[0].map((_, c) => Math.max(MIN_COL_WIDTH, ...norm.map((r) => cellWidth(r[c]))));
	const border = '+' + widths.map((w) => '-'.repeat(w + 2)).join('+') + '+';
	const out = [border];
	for (const row of norm) {
		const cells = row.map((cell) => cell.split('\n'));
		for (let sub = 0; sub < rowHeight(row); sub++) {
			out.push('| ' + cells.map((l, c) => (l[sub] || '') + ' '.repeat(widths[c] - textWidth(l[sub] || ''))).join(' | ') + ' |');
		}
		out.push(border);
	}
	return out;
}

/**
 * Index, in formatTable(rows), of line `sub` of row `row`.
 * @param {string[][]} rows
 * @param {number} row
 * @param {number} [sub]
 */
function lineIndexOf(rows, row, sub = 0) {
	let index = 1;
	for (let r = 0; r < row; r++) index += rowHeight(rows[r]) + 1;
	return index + Math.min(sub, rowHeight(rows[row]) - 1);
}

/**
 * The run of consecutive table lines around `index`, or null if that line is
 * not part of a table.
 * @param {string[]} lines
 * @param {number} index
 * @returns {{start: number, end: number}|null}
 */
function tableRange(lines, index) {
	if (index < 0 || index >= lines.length || !isTableLine(lines[index])) return null;
	let start = index;
	let end = index;
	while (start > 0 && isTableLine(lines[start - 1])) start--;
	while (end < lines.length - 1 && isTableLine(lines[end + 1])) end++;
	return { start, end };
}

/**
 * Which row of the parsed table the line at `index` belongs to. A border counts
 * as the row above it; the top border gives -1 ("before the first row").
 * @param {string[]} tableLines
 * @param {number} index
 */
function rowIndexAt(tableLines, index) {
	if (!tableLines.length) return -1;
	return readTable(tableLines).where[Math.min(Math.max(index, 0), tableLines.length - 1)].row;
}

/**
 * Which column the character offset falls in, or null when unknown.
 * @param {string} line
 * @param {number|null} offset
 * @returns {number|null}
 */
function colIndexAt(line, offset) {
	if (offset === null || offset === undefined || !isTableLine(line)) return null;
	const mark = isBorderLine(line) && line.trim().startsWith('+') ? '+' : '|';
	const before = line.slice(0, offset).split(mark).length - 1;
	return Math.max(0, before - 1);
}

/**
 * Offsets where the text of each cell starts in a `| a | b |` line.
 * @param {string} line
 * @returns {number[]}
 */
function cellStarts(line) {
	const out = [];
	for (let i = 0; i < line.length; i++) if (line[i] === '|') out.push(Math.min(i + 2, line.length));
	if (out.length > 1 && line.trimEnd().endsWith('|')) out.pop();
	return out;
}

/**
 * The cell reached from (row, col) by Tab (dir 1) or Shift+Tab (dir -1). Tab
 * past the last cell adds a row; Shift+Tab on the first cell stays there.
 * @param {string[][]} rows
 * @param {number} row
 * @param {number} col
 * @param {1|-1} dir
 * @returns {{rows: string[][], row: number, col: number}}
 */
function moveCell(rows, row, col, dir) {
	let norm = normalizeRows(rows.length ? rows : [['']]);
	const cols = norm[0].length;
	let r = Math.min(Math.max(row, 0), norm.length - 1);
	let c = Math.min(Math.max(col, 0), cols - 1) + dir;
	if (c >= cols) {
		c = 0;
		r++;
		if (r >= norm.length) norm = addRow(norm, norm.length - 1);
	} else if (c < 0) {
		if (r === 0) c = 0;
		else {
			c = cols - 1;
			r--;
		}
	}
	return { rows: norm, row: r, col: c };
}

/**
 * Break line `sub` of a cell in two at character `into`, as Enter does in text.
 * @param {string[][]} rows
 * @param {number} row
 * @param {number} col
 * @param {number} sub
 * @param {number} into
 * @returns {string[][]}
 */
function breakCellLine(rows, row, col, sub, into) {
	const norm = normalizeRows(rows).map((r) => r.slice());
	const lines = norm[row][col].split('\n');
	while (lines.length <= sub) lines.push('');
	const at = Math.min(Math.max(into, 0), lines[sub].length);
	lines.splice(sub, 1, lines[sub].slice(0, at).trimEnd(), lines[sub].slice(at).trimStart());
	norm[row][col] = lines.join('\n');
	return norm;
}

/**
 * Where the caret should go in the redrawn line so it stays at the same spot
 * of the same cell.
 * @param {string} oldLine
 * @param {number} oldOffset
 * @param {string} newLine
 */
function carryOffset(oldLine, oldOffset, newLine) {
	const oldStarts = cellStarts(oldLine);
	const newStarts = cellStarts(newLine);
	const col = Math.min(colIndexAt(oldLine, oldOffset) || 0, oldStarts.length - 1, newStarts.length - 1);
	if (col < 0) return 0;
	const cell = parseRow(newLine)[col] || '';
	const into = Math.min(Math.max(oldOffset - oldStarts[col], 0), cell.length);
	return newStarts[col] + into;
}

/** @param {string[][]} rows @param {number} after  row to insert below (-1 = on top) */
function addRow(rows, after) {
	const norm = normalizeRows(rows);
	const at = Math.min(Math.max(after + 1, 0), norm.length);
	return [...norm.slice(0, at), Array(norm[0] ? norm[0].length : 1).fill(''), ...norm.slice(at)];
}

/** @param {string[][]} rows @param {number} index */
function removeRow(rows, index) {
	return normalizeRows(rows).filter((_, i) => i !== index);
}

/** @param {string[][]} rows @param {number|null} after  column to insert after (null = at the end) */
function addColumn(rows, after) {
	return normalizeRows(rows).map((r) => {
		const at = after === null ? r.length : Math.min(Math.max(after + 1, 0), r.length);
		return [...r.slice(0, at), '', ...r.slice(at)];
	});
}

/** @param {string[][]} rows @param {number} index */
function removeColumn(rows, index) {
	return normalizeRows(rows).map((r) => r.filter((_, c) => c !== index));
}

/**
 * Rows from loose text lines: `|`, tab, `;` or `,` separated (first one found,
 * in that order). Lines without a separator become one-cell rows.
 * @param {string[]} lines
 * @returns {string[][]}
 */
function rowsFromText(lines) {
	const kept = lines.filter((l) => l.trim() !== '' && !isBorderLine(l));
	const sep = ['|', '\t', ';', ','].find((s) => kept.some((l) => l.includes(s)));
	if (!sep) return normalizeRows(kept.map((l) => [l.trim()]));
	return normalizeRows(kept.map((l) => (sep === '|' ? parseRow(l) : l.split(sep).map((c) => c.trim()))));
}

// ---------------------------------------------------------------------------
// DOM helpers: where the caret is, which lines are selected
// ---------------------------------------------------------------------------

/** @param {Node|null} node */
function closestLine(node) {
	const el = node && (node.nodeType === Node.ELEMENT_NODE ? /** @type {Element} */ (node) : node.parentElement);
	return el ? el.closest(LISTITEM_SELECTOR) : null;
}

/**
 * Text nodes that belong to this line itself (not to nested child lines).
 * @param {Element} li
 * @returns {Text[]}
 */
function ownTextNodes(li) {
	/** @type {Text[]} */
	const nodes = [];
	const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
	for (let n = walker.nextNode(); n; n = walker.nextNode()) {
		const parent = n.parentElement;
		if (parent && parent.closest(LISTITEM_SELECTOR) === li) nodes.push(/** @type {Text} */ (n));
	}
	return nodes;
}

/**
 * Character offset of a DOM point within the line's own rendered text.
 * @param {Text[]} texts
 * @param {Node} node
 * @param {number} offset
 */
function offsetInLine(texts, node, offset) {
	const point = document.createRange();
	point.setStart(node, offset);
	let idx = 0;
	for (const t of texts) {
		if (t === node) return idx + offset;
		if (point.comparePoint(t, t.length) <= 0) idx += t.length;
		else break;
	}
	return idx;
}

/**
 * @param {number} x
 * @param {number} y
 * @returns {{node: Node, offset: number}|null}
 */
function caretAt(x, y) {
	const doc = /** @type {any} */ (document);
	if (doc.caretPositionFromPoint) {
		const p = doc.caretPositionFromPoint(x, y);
		return p ? { node: p.offsetNode, offset: p.offset } : null;
	}
	if (doc.caretRangeFromPoint) {
		const r = doc.caretRangeFromPoint(x, y);
		return r ? { node: r.startContainer, offset: r.startOffset } : null;
	}
	return null;
}

/**
 * The caret line and, when it can be worked out, the character offset in it.
 * @param {Element} root
 * @returns {{guid: string, offset: number|null}|null}
 */
function readCaret(root) {
	const li = root.querySelector(CARET_LINE_SELECTOR) || closestLine(window.getSelection()?.focusNode || null);
	const guid = li && li.getAttribute('data-guid');
	if (!li || !guid) return null;

	let offset = null;
	const texts = ownTextNodes(li);
	const sel = window.getSelection();
	if (sel && sel.focusNode && closestLine(sel.focusNode) === li && sel.focusNode.nodeType === Node.TEXT_NODE) {
		offset = offsetInLine(texts, sel.focusNode, sel.focusOffset);
	} else {
		// Thymer draws its own caret: hit-test the text right under it.
		const lineRect = li.getBoundingClientRect();
		for (const caret of /** @type {HTMLElement[]} */ (Array.from(document.querySelectorAll(CARET_SELECTOR)))) {
			const r = caret.getBoundingClientRect();
			const y = r.top + r.height / 2;
			if (r.height < 1 || y < lineRect.top || y > lineRect.bottom) continue;
			const saved = caret.style.pointerEvents;
			caret.style.pointerEvents = 'none';
			try {
				const hit = caretAt(r.left + 1, y);
				if (hit && closestLine(hit.node) === li) offset = offsetInLine(texts, hit.node, hit.offset);
			} finally {
				caret.style.pointerEvents = saved;
			}
			if (offset !== null) break;
		}
	}
	return { guid, offset };
}

/** @param {Element} root @param {string} guid */
function findLine(root, guid) {
	return root.querySelector(`${LISTITEM_SELECTOR}[data-guid="${CSS.escape(guid)}"]`);
}

/** @param {Element} li */
function renderedText(li) {
	return ownTextNodes(li)
		.map((t) => t.data)
		.join('');
}

/** True for a line of a code block, where tables live. */
function inCodeBlock(li) {
	return !!li.closest(CODE_BLOCK_SELECTOR);
}

/**
 * Screen point of the character at `offset` in the line's own text.
 * @param {Element} li
 * @param {number} offset
 * @returns {{x: number, y: number}|null}
 */
function pointAtOffset(li, offset) {
	let idx = 0;
	for (const t of ownTextNodes(li)) {
		if (offset <= idx + t.length && t.length) {
			const o = Math.min(offset - idx, t.length);
			const range = document.createRange();
			// Measure a real character: an empty range has no box in some browsers.
			const atEnd = o >= t.length;
			range.setStart(t, atEnd ? o - 1 : o);
			range.setEnd(t, atEnd ? o : o + 1);
			const rect = range.getBoundingClientRect();
			if (!rect.height) return null;
			return { x: atEnd ? rect.right - 1 : rect.left + 1, y: rect.top + rect.height / 2 };
		}
		idx += t.length;
	}
	return null;
}

/**
 * Put the editor caret on a character by clicking it. Thymer ignores bare mouse
 * events: it needs the pointer events that come with a real click.
 * @param {Element} li
 * @param {number} offset
 * @returns {boolean} false when the character is not on screen
 */
function clickCaretAt(li, offset) {
	li.scrollIntoView({ block: 'nearest' });
	const pt = pointAtOffset(li, offset);
	if (!pt) return false;
	const el = document.elementFromPoint(pt.x, pt.y);
	if (!el || closestLine(el) !== li) return false;
	const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: pt.x, clientY: pt.y, button: 0, detail: 1 };
	const pointer = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
	el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
	el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
	el.dispatchEvent(new PointerEvent('pointerup', pointer));
	el.dispatchEvent(new MouseEvent('mouseup', base));
	el.dispatchEvent(new MouseEvent('click', base));
	return true;
}

/**
 * GUIDs of the selected lines, in the order they appear on screen.
 * @param {Element} root
 * @returns {string[]}
 */
function readSelectedLines(root) {
	const lines = /** @type {Element[]} */ (Array.from(root.querySelectorAll(LISTITEM_SELECTOR)));
	const hit = new Set();

	const rects = lines.map((li) => ({ li, rect: li.getBoundingClientRect() }));
	for (const h of Array.from(root.querySelectorAll(SELECTION_HIGHLIGHT_SELECTOR))) {
		const r = h.getBoundingClientRect();
		if (r.height < 1) continue;
		const y = r.top + r.height / 2;
		// Innermost line containing the rectangle's middle: nested lines come after their parent.
		let found = null;
		for (const { li, rect } of rects) if (rect.height > 0 && y >= rect.top && y <= rect.bottom) found = li;
		if (found) hit.add(found);
	}

	if (!hit.size) {
		const sel = window.getSelection();
		if (sel && sel.rangeCount && !sel.isCollapsed) {
			const range = sel.getRangeAt(0);
			for (const li of lines) if (ownTextNodes(li).some((t) => range.intersectsNode(t))) hit.add(li);
		}
	}

	return lines.filter((li) => hit.has(li)).map((li) => /** @type {string} */ (li.getAttribute('data-guid')));
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

/** Plain text of a line: what a code block shows. */
function lineText(item) {
	return (item.segments || [])
		.map((seg) => (typeof seg.text === 'string' ? seg.text : (seg.text && (seg.text.title || seg.text.link)) || ''))
		.join('');
}

class Plugin extends AppPlugin {
	onLoad() {
		/** @type {{caret: {guid: string, offset: number|null}|null, selected: string[], at: number}|null} */
		this.stash = null;
		this.busy = false;
		/** @type {{guid: string, row: string, col: number|null}|null} the table cell the caret was last seen in */
		this.lastCell = null;
		this.mouseDown = false;

		const commands = [
			['Table: New', 'table', () => this.newTable()],
			['Table: Align', 'align-justified', () => this.edit('align')],
			['Table: Add row', 'text-plus', () => this.edit('addRow')],
			['Table: Add column', 'column-insert-right', () => this.edit('addColumn')],
			['Table: Delete row', 'circle-minus', () => this.edit('removeRow')],
			['Table: Delete column', 'trash', () => this.edit('removeColumn')],
			['Table: From selection', 'table-dashed', () => this.fromSelection()],
		];
		for (const [label, icon, fn] of commands) {
			this.ui.addCommandPaletteCommand({ label, icon, onSelected: () => void this.guarded(fn) });
		}

		// Remember the caret and selection before the Command Palette takes focus.
		this.onEditorActivity = () => this.capture();
		this.onEditorActivityLater = () => requestAnimationFrame(() => this.capture());
		document.addEventListener('selectionchange', this.onEditorActivityLater, true);
		window.addEventListener('mouseup', this.onEditorActivityLater, true);
		window.addEventListener('keyup', this.onEditorActivityLater, true);
		window.addEventListener('keydown', this.onEditorActivity, true); // before Ctrl/Cmd+P opens the palette

		this.onTab = (ev) => this.handleKey(ev);
		this.onMouseDown = () => (this.mouseDown = true);
		this.onMouseUp = () => (this.mouseDown = false);
		window.addEventListener('keydown', this.onTab, true);
		window.addEventListener('mousedown', this.onMouseDown, true);
		window.addEventListener('mouseup', this.onMouseUp, true);
	}

	onUnload() {
		document.removeEventListener('selectionchange', this.onEditorActivityLater, true);
		window.removeEventListener('mouseup', this.onEditorActivityLater, true);
		window.removeEventListener('keyup', this.onEditorActivityLater, true);
		window.removeEventListener('keydown', this.onEditorActivity, true);
		window.removeEventListener('keydown', this.onTab, true);
		window.removeEventListener('mousedown', this.onMouseDown, true);
		window.removeEventListener('mouseup', this.onMouseUp, true);
	}

	/**
	 * Run one command at a time and never let an error escape into the app.
	 * `automatic` is for what the plugin does unasked (Tab, redraw on leaving a
	 * cell): it stays silent on errors and keeps the remembered caret.
	 */
	async guarded(fn, automatic = false) {
		if (this.busy) return;
		this.busy = true;
		try {
			await fn();
		} catch (e) {
			if (!automatic) this.toast('Table: something went wrong', String((e && e.message) || e));
		} finally {
			this.busy = false;
			if (!automatic) this.stash = null;
			this.lastCell = this.cellAt(this.scanRoot(), readCaret(this.scanRoot()));
		}
	}

	/** The element of the active panel, or the whole document as a fallback. */
	scanRoot() {
		const panel = this.ui.getActivePanel();
		return (panel && panel.getElement()) || document.body;
	}

	capture() {
		if (this.busy) return;
		try {
			// Only track while the editor has focus; the Command Palette must not reset it.
			const inEditor = closestLine(document.activeElement) || closestLine(window.getSelection()?.focusNode || null);
			const root = this.scanRoot();
			const caret = readCaret(root);
			const selected = readSelectedLines(root);
			if ((caret && inEditor) || selected.length) this.stash = { caret, selected, at: Date.now() };
			if (inEditor) this.trackCell(root, caret, selected.length > 0);
		} catch (e) {
			// Never let caret tracking break typing in the editor.
		}
	}

	/**
	 * The table cell holding the caret, or null when the caret is not in a table.
	 * `row` names the table row: the guid of the first of its text lines.
	 * @param {Element} root
	 * @param {{guid: string, offset: number|null}|null} caret
	 * @returns {{guid: string, row: string, col: number|null}|null}
	 */
	cellAt(root, caret) {
		const li = caret && findLine(root, caret.guid);
		if (!li || !inCodeBlock(li)) return null;
		const text = renderedText(li);
		if (!isTableLine(text)) return null;
		let first = li;
		if (isRowLine(text)) {
			for (let prev = li.previousElementSibling; prev && prev.matches(LISTITEM_SELECTOR) && isRowLine(renderedText(prev)); prev = prev.previousElementSibling) first = prev;
		}
		return { guid: caret.guid, row: first.getAttribute('data-guid') || caret.guid, col: colIndexAt(text, caret.offset) };
	}

	/** Redraw a table when the caret leaves one of its cells. */
	trackCell(root, caret, selecting) {
		const now = this.cellAt(root, caret);
		const before = this.lastCell;
		this.lastCell = now;
		if (!before || this.mouseDown || selecting) return;
		if (now && now.row === before.row && now.col === before.col) return;
		void this.guarded(() => this.redrawAround(before, caret), true);
	}

	/**
	 * A table and the caret's place in it.
	 * @param {string} guid  a line of the table
	 * @param {{guid: string, offset: number|null}|null} caret
	 */
	async tableAt(guid, caret) {
		const ctx = await this.lineContext(guid);
		if (!ctx || !ctx.inCodeBlock) return null;
		const texts = ctx.siblings.map(lineText);
		const range = tableRange(texts, ctx.index);
		if (!range) return null;
		const tableLines = texts.slice(range.start, range.end + 1);
		const at = caret ? ctx.siblings.findIndex((s) => s.guid === caret.guid) : -1;
		const inTable = at >= range.start && at <= range.end;
		const table = readTable(tableLines, inTable ? at - range.start : -1);
		const onRow = inTable && isRowLine(texts[at]);
		return {
			ctx,
			range,
			tableLines,
			rows: table.rows,
			// The caret's text line, when it is on one: its row, line in the row, column.
			caret: onRow
				? {
						text: texts[at],
						offset: caret.offset,
						row: table.where[at - range.start].row,
						sub: table.where[at - range.start].sub || 0,
						col: Math.min(colIndexAt(texts[at], caret.offset) || 0, table.rows[0].length - 1),
					}
				: null,
		};
	}

	/**
	 * Redraw the table the caret just left, keeping the caret where it is now.
	 * @param {{guid: string, row: string}} left
	 * @param {{guid: string, offset: number|null}|null} caret
	 */
	async redrawAround(left, caret) {
		// The line may be gone (joined with another by Backspace): fall back on the row's first line.
		const t = (await this.tableAt(left.guid, caret)) || (await this.tableAt(left.row, caret));
		if (!t) return;
		const lines = formatTable(t.rows);
		if (lines.length === t.tableLines.length && lines.every((l, i) => l === t.tableLines[i])) return;

		// Lines are rewritten in place, so a row can end up on another line: note where the caret belongs.
		let target = null;
		if (t.caret && t.caret.offset !== null) {
			const index = lineIndexOf(t.rows, t.caret.row, t.caret.sub);
			target = { index, offset: carryOffset(t.caret.text, t.caret.offset, lines[index]) };
		}
		await this.writeLines(t.ctx, t.range.start, t.range.end, lines);
		if (target) await this.placeCaret(t.ctx, t.range.start, target.index, target.offset, lines[target.index]);
	}

	/**
	 * Keys inside a table row. Tab / Shift+Tab: next / previous cell.
	 * Shift+Enter: break the line inside the cell.
	 * @param {KeyboardEvent} ev
	 */
	handleKey(ev) {
		if (ev.ctrlKey || ev.metaKey || ev.altKey || !ev.isTrusted) return;
		const lineBreak = ev.key === 'Enter' && ev.shiftKey;
		if (ev.key !== 'Tab' && !lineBreak) return;
		let caret = null;
		try {
			const root = this.scanRoot();
			caret = readCaret(root);
			const li = caret && findLine(root, caret.guid);
			if (!li || !inCodeBlock(li) || !isRowLine(renderedText(li))) return;
		} catch (e) {
			return;
		}
		ev.preventDefault();
		ev.stopImmediatePropagation();
		const dir = ev.shiftKey ? -1 : 1;
		void this.guarded(() => (lineBreak ? this.breakLine(caret) : this.tabMove(caret, dir)), true);
	}

	/**
	 * @param {{guid: string, offset: number|null}} caret
	 * @param {1|-1} dir
	 */
	async tabMove(caret, dir) {
		const t = await this.tableAt(caret.guid, caret);
		if (!t || !t.caret) return;
		const to = moveCell(t.rows, t.caret.row, t.caret.col, dir);
		const lines = formatTable(to.rows);
		const index = lineIndexOf(to.rows, to.row);
		await this.writeLines(t.ctx, t.range.start, t.range.end, lines);
		await this.placeCaret(t.ctx, t.range.start, index, cellStarts(lines[index])[to.col], lines[index]);
	}

	/**
	 * Shift+Enter: the text after the caret goes to a new line of the same cell.
	 * @param {{guid: string, offset: number|null}} caret
	 */
	async breakLine(caret) {
		const t = await this.tableAt(caret.guid, caret);
		if (!t || !t.caret) return;
		const { row, col, sub, text, offset } = t.caret;
		const start = cellStarts(text)[col];
		const into = offset === null || start === undefined ? Infinity : offset - start;
		const rows = breakCellLine(t.rows, row, col, sub, into);
		const lines = formatTable(rows);
		const index = lineIndexOf(rows, row, sub + 1);
		await this.writeLines(t.ctx, t.range.start, t.range.end, lines);
		await this.placeCaret(t.ctx, t.range.start, index, cellStarts(lines[index])[col], lines[index]);
	}

	/**
	 * Put the caret at `offset` of the table line `index` (counted from the
	 * table's first line), once the editor shows that line as `expected`.
	 */
	async placeCaret(ctx, start, index, offset, expected) {
		let item = ctx.siblings[start + index];
		if (!item || index > ctx.siblings.length - 1 - start) item = null;
		// Lines created by the redraw are not in the old sibling list: read it again.
		const fresh = await this.lineContext(ctx.siblings[start].guid);
		if (fresh) item = fresh.siblings[fresh.index + index] || item;
		if (!item) return;
		// Timers, not animation frames: those stop while the window is hidden and would hang the plugin.
		const deadline = Date.now() + RENDER_WAIT_MS;
		while (Date.now() < deadline) {
			const li = findLine(this.scanRoot(), item.guid);
			if (li && renderedText(li) === expected) {
				clickCaretAt(li, offset);
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 16));
		}
	}

	/** The remembered editor state, or what the editor shows right now. */
	editorState() {
		if (this.stash && Date.now() - this.stash.at < STASH_MAX_AGE_MS) return this.stash;
		const root = this.scanRoot();
		return { caret: readCaret(root), selected: readSelectedLines(root), at: Date.now() };
	}

	/**
	 * A line with its siblings (the lines sharing its parent, in order).
	 * @param {string} guid
	 */
	async lineContext(guid) {
		const item = await this.data.getLineItem(guid);
		if (!item) return null;
		const record = item.getRecord();
		const topLevel = !item.parent_guid || item.parent_guid === record.guid;
		const parent = topLevel ? null : await this.data.getLineItem(item.parent_guid);
		if (!topLevel && !parent) return null;
		const siblings = (await record.getLineItems()).filter((i) => (topLevel ? !i.parent_guid || i.parent_guid === record.guid : i.parent_guid === item.parent_guid));
		const index = siblings.findIndex((s) => s.guid === guid);
		if (index < 0) return null;
		return {
			item,
			record,
			parentItem: parent,
			inCodeBlock: !!parent && parent.type === 'block' && !!parent.getHighlightLanguage(),
			siblings,
			index,
		};
	}

	/**
	 * Replace the lines siblings[start..end] with `lines`. In a code block they
	 * are rewritten in place; elsewhere they move into a new code block, since
	 * the grid only lines up in a monospace font.
	 */
	async writeLines(ctx, start, end, lines) {
		const old = ctx.siblings.slice(start, end + 1);
		const seg = (text) => [{ type: 'text', text }];

		if (!ctx.inCodeBlock) {
			if (old.some((item) => item.children && item.children.length)) {
				this.toast('Table: cannot convert', 'Some of these lines have nested lines under them.');
				return;
			}
			await this.createBlock(ctx.record, ctx.parentItem, old[old.length - 1], lines);
			for (const item of old) await item.delete();
			return;
		}

		let last = start > 0 ? ctx.siblings[start - 1] : null;
		for (let i = 0; i < lines.length; i++) {
			if (i < old.length) {
				if (lineText(old[i]) !== lines[i]) await old[i].setSegments(seg(lines[i]));
				last = old[i];
			} else {
				const made = await ctx.record.createLineItem(ctx.parentItem, last, 'text', seg(lines[i]), null);
				if (!made) throw new Error('Thymer refused to create a line.');
				last = made;
			}
		}
		for (const item of old.slice(lines.length)) await item.delete();
	}

	/** A plain-text code block holding `lines`, placed after `afterItem`. */
	async createBlock(record, parentItem, afterItem, lines) {
		const block = await record.createLineItem(parentItem, afterItem, 'block', null, null);
		if (!block) throw new Error('Thymer refused to create a code block.');
		await block.setHighlightLanguage('plaintext');
		let last = null;
		for (const text of lines) {
			last = await record.createLineItem(block, last, 'text', [{ type: 'text', text }], null);
			if (!last) throw new Error('Thymer refused to create a line.');
		}
		return block;
	}

	/**
	 * @param {'align'|'addRow'|'addColumn'|'removeRow'|'removeColumn'} op
	 * @param {{guid: string, offset: number|null}|null} [caret]  defaults to the editor caret
	 */
	async edit(op, caret = this.editorState().caret) {
		const ctx = caret && (await this.lineContext(caret.guid));
		if (!ctx) {
			this.toast('Table: no cursor', 'Put the cursor inside a table first.');
			return;
		}
		const texts = ctx.siblings.map(lineText);
		const range = tableRange(texts, ctx.index);
		if (!range) {
			this.toast('Table: not a table', 'Put the cursor on a line that starts with | first.');
			return;
		}

		const tableLines = texts.slice(range.start, range.end + 1);
		let rows = parseTable(tableLines);
		if (!rows.length) rows = [['']];
		const row = rowIndexAt(tableLines, ctx.index - range.start);
		const col = colIndexAt(texts[ctx.index], caret.offset);
		const lastCol = rows[0].length - 1;

		if (op === 'addRow') rows = addRow(rows, row);
		if (op === 'addColumn') rows = addColumn(rows, col === null ? null : Math.min(col, lastCol));
		if (op === 'removeRow') {
			if (rows.length < 2) return this.toast('Table: last row', 'Delete the code block to remove the table.');
			rows = removeRow(rows, Math.max(row, 0));
		}
		if (op === 'removeColumn') {
			if (lastCol < 1) return this.toast('Table: last column', 'Delete the code block to remove the table.');
			rows = removeColumn(rows, col === null ? lastCol : Math.min(col, lastCol));
		}

		await this.writeLines(ctx, range.start, range.end, formatTable(rows));
	}

	/** @param {{guid: string, offset: number|null}|null} [caret] */
	async newTable(caret = this.editorState().caret) {
		const lines = formatTable([['Col 1', 'Col 2', 'Col 3'], ['', '', ''], ['', '', '']]);
		const ctx = caret && (await this.lineContext(caret.guid));
		if (ctx) {
			// Inside a code block the new table goes after the block, not into it.
			if (ctx.inCodeBlock) {
				const outer = await this.lineContext(ctx.parentItem.guid);
				if (outer) return void (await this.createBlock(outer.record, outer.parentItem, outer.item, lines));
			}
			await this.createBlock(ctx.record, ctx.parentItem, ctx.item, lines);
			return;
		}
		const panel = this.ui.getActivePanel();
		const record = panel ? panel.getActiveRecord() : null;
		if (!record) {
			this.toast('Table: no page open', 'Open a page first.');
			return;
		}
		const top = (await record.getLineItems()).filter((i) => !i.parent_guid || i.parent_guid === record.guid);
		await this.createBlock(record, null, top.length ? top[top.length - 1] : null, lines);
	}

	/** @param {string[]} [selected]  defaults to the editor selection */
	async fromSelection(selected = this.editorState().selected) {
		const first = selected.length ? await this.lineContext(selected[0]) : null;
		if (!first) {
			this.toast('Table: nothing selected', 'Select the lines to turn into a table first.');
			return;
		}
		const wanted = new Set(selected);
		const indexes = first.siblings.map((s, i) => (wanted.has(s.guid) ? i : -1)).filter((i) => i >= 0);
		const start = indexes[0];
		const end = indexes[indexes.length - 1];
		if (indexes.length !== selected.length || end - start + 1 !== indexes.length) {
			this.toast('Table: cannot convert', 'Select lines that are next to each other, at the same level.');
			return;
		}
		const rows = rowsFromText(first.siblings.slice(start, end + 1).map(lineText));
		if (!rows.length) {
			this.toast('Table: nothing to convert', 'The selected lines are empty.');
			return;
		}
		await this.writeLines(first, start, end, formatTable(rows));
	}

	/**
	 * @param {string} title
	 * @param {string} message
	 */
	toast(title, message) {
		this.ui.addToaster({ title, message, dismissible: true, autoDestroyTime: 3500 });
	}
}
