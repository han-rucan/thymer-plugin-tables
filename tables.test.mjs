// Tests for the pure logic in plugin.js. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./plugin.js', import.meta.url), 'utf8');
const names =
	'isBorderLine, isRowLine, parseRow, parseTable, formatTable, tableRange, rowIndexAt, colIndexAt, addRow, removeRow, addColumn, removeColumn, rowsFromText, cellStarts, moveCell, carryOffset, readTable, lineIndexOf, breakCellLine';
const t = new Function('AppPlugin', `${src}\nreturn { ${names} };`)(class {});

const DRAWN = [
	'+------+---------+--------------+',
	'| Nome | Stato   | Note         |',
	'+------+---------+--------------+',
	'| Alfa | ok      | prima riga   |',
	'+------+---------+--------------+',
	'| Beta | da fare | seconda riga |',
	'+------+---------+--------------+',
];
const ROWS = [
	['Nome', 'Stato', 'Note'],
	['Alfa', 'ok', 'prima riga'],
	['Beta', 'da fare', 'seconda riga'],
];

test('borders and rows are told apart', () => {
	assert.equal(t.isBorderLine('+----+---+'), true);
	assert.equal(t.isBorderLine('| --- | :---: |'), true);
	assert.equal(t.isBorderLine('| - | - |'), false);
	assert.equal(t.isBorderLine('----'), false);
	assert.equal(t.isRowLine('| a | b |'), true);
	assert.equal(t.isRowLine('  | a | b'), true);
	assert.equal(t.isRowLine('a | b'), false);
	assert.equal(t.isRowLine('+---+'), false);
});

test('a drawn table parses and formats back to itself', () => {
	assert.deepEqual(t.parseTable(DRAWN), ROWS);
	assert.deepEqual(t.formatTable(ROWS), DRAWN);
});

test('loose lines after the last border become rows and are realigned', () => {
	const loose = [...DRAWN.slice(0, 5), '| Gamma la lunga | ok | boh', '| solo'];
	assert.deepEqual(t.formatTable(t.parseTable(loose)), [
		'+----------------+-------+------------+',
		'| Nome           | Stato | Note       |',
		'+----------------+-------+------------+',
		'| Alfa           | ok    | prima riga |',
		'+----------------+-------+------------+',
		'| Gamma la lunga | ok    | boh        |',
		'| solo           |       |            |',
		'+----------------+-------+------------+',
	]);
});

const TALL = [
	'+------+---------+',
	'| Alfa | prima   |',
	'|      | seconda |',
	'+------+---------+',
	'| Beta | sola    |',
	'+------+---------+',
];

test('text lines between two borders are one row with multi-line cells', () => {
	const { rows, where } = t.readTable(TALL);
	assert.deepEqual(rows, [
		['Alfa', 'prima\nseconda'],
		['Beta', 'sola'],
	]);
	assert.deepEqual(where, [
		{ row: -1, sub: null },
		{ row: 0, sub: 0 },
		{ row: 0, sub: 1 },
		{ row: 0, sub: null },
		{ row: 1, sub: 0 },
		{ row: 1, sub: null },
	]);
	assert.deepEqual(t.formatTable(rows), TALL);
	assert.equal(t.lineIndexOf(rows, 0, 1), 2);
	assert.equal(t.lineIndexOf(rows, 1), 4);
	assert.equal(t.rowIndexAt(TALL, 2), 0);
	assert.equal(t.rowIndexAt(TALL, 4), 1);
});

test('a line empty in every cell is dropped, unless the caret is on it', () => {
	const lines = ['+---+---+', '| a | b |', '|   |   |', '+---+---+'];
	assert.deepEqual(t.readTable(lines).rows, [['a', 'b']]);
	assert.deepEqual(t.readTable(lines).where[2], { row: 0, sub: 0 });
	const kept = t.readTable(lines, 2);
	assert.deepEqual(kept.rows, [['a\n', 'b\n']]);
	assert.deepEqual(kept.where[2], { row: 0, sub: 1 });
	assert.deepEqual(t.formatTable(kept.rows), ['+-----+-----+', '| a   | b   |', '|     |     |', '+-----+-----+']);
	// A row never loses its only line.
	assert.deepEqual(t.readTable(['+---+', '|   |', '+---+']).rows, [['']]);
});

test('Shift+Enter breaks one line of one cell at the caret', () => {
	const rows = [['Alfa', 'prima seconda']];
	assert.deepEqual(t.breakCellLine(rows, 0, 1, 0, 6), [['Alfa', 'prima\nseconda']]);
	assert.deepEqual(t.breakCellLine(rows, 0, 1, 0, Infinity), [['Alfa', 'prima seconda\n']]);
	assert.deepEqual(t.breakCellLine([['a', 'x\ny z\nw']], 0, 1, 1, 1), [['a', 'x\ny\nz\nw']]);
	assert.deepEqual(t.breakCellLine([['a', 'x']], 0, 0, 1, 0), [['a\n\n', 'x']]);
	assert.deepEqual(t.formatTable(t.breakCellLine(rows, 0, 1, 0, 6)), [
		'+------+---------+',
		'| Alfa | prima   |',
		'|      | seconda |',
		'+------+---------+',
	]);
});

test('markdown tables are understood', () => {
	assert.deepEqual(t.parseTable(['| a | b |', '| --- | --- |', '| c | d |']), [
		['a', 'b'],
		['c', 'd'],
	]);
});

test('empty cells keep a minimum width and wide characters count once', () => {
	assert.deepEqual(t.formatTable([['', 'é😀']]), ['+-----+-----+', '|     | é😀  |', '+-----+-----+']);
});

test('the table is the run of table lines around the caret', () => {
	const lines = ['intro', ...DRAWN, '', '| other |'];
	assert.deepEqual(t.tableRange(lines, 3), { start: 1, end: 7 });
	assert.deepEqual(t.tableRange(lines, 9), { start: 9, end: 9 });
	assert.equal(t.tableRange(lines, 0), null);
	assert.equal(t.tableRange(lines, 8), null);
});

test('caret row: a border belongs to the row above it', () => {
	assert.equal(t.rowIndexAt(DRAWN, 0), -1);
	assert.equal(t.rowIndexAt(DRAWN, 1), 0);
	assert.equal(t.rowIndexAt(DRAWN, 2), 0);
	assert.equal(t.rowIndexAt(DRAWN, 5), 2);
	assert.equal(t.rowIndexAt(DRAWN, 6), 2);
});

test('caret column comes from the separators before it', () => {
	assert.equal(t.colIndexAt(DRAWN[1], 0), 0);
	assert.equal(t.colIndexAt(DRAWN[1], 3), 0);
	assert.equal(t.colIndexAt(DRAWN[1], 10), 1);
	assert.equal(t.colIndexAt(DRAWN[1], DRAWN[1].length), 3); // past the end: caller clamps
	assert.equal(t.colIndexAt(DRAWN[0], 9), 1);
	assert.equal(t.colIndexAt(DRAWN[1], null), null);
});

test('rows and columns are added and removed', () => {
	const rows = [
		['a', 'b'],
		['c', 'd'],
	];
	assert.deepEqual(t.addRow(rows, 0), [['a', 'b'], ['', ''], ['c', 'd']]);
	assert.deepEqual(t.addRow(rows, -1), [['', ''], ['a', 'b'], ['c', 'd']]);
	assert.deepEqual(t.addRow(rows, 9), [['a', 'b'], ['c', 'd'], ['', '']]);
	assert.deepEqual(t.removeRow(rows, 0), [['c', 'd']]);
	assert.deepEqual(t.addColumn(rows, 0), [['a', '', 'b'], ['c', '', 'd']]);
	assert.deepEqual(t.addColumn(rows, null), [['a', 'b', ''], ['c', 'd', '']]);
	assert.deepEqual(t.removeColumn(rows, 1), [['a'], ['c']]);
});

test('loose text becomes rows', () => {
	assert.deepEqual(t.rowsFromText(['a, b, c', '', 'd, e']), [['a', 'b', 'c'], ['d', 'e', '']]);
	assert.deepEqual(t.rowsFromText(['a\tb, x', 'c\td']), [['a', 'b, x'], ['c', 'd']]);
	assert.deepEqual(t.rowsFromText(['a | b', '|---|---|', 'c | d']), [['a', 'b'], ['c', 'd']]);
	assert.deepEqual(t.rowsFromText(['one', 'two']), [['one'], ['two']]);
});

test('cells start two characters after each separator', () => {
	assert.deepEqual(t.cellStarts(DRAWN[1]), [2, 9, 19]);
	assert.deepEqual(t.cellStarts('| a | b'), [2, 6]);
	assert.deepEqual(t.cellStarts('|'), [1]);
});

test('Tab walks the cells, wraps to the next row and adds one at the end', () => {
	const rows = [
		['a', 'b'],
		['c', 'd'],
	];
	assert.deepEqual(t.moveCell(rows, 0, 0, 1), { rows, row: 0, col: 1 });
	assert.deepEqual(t.moveCell(rows, 0, 1, 1), { rows, row: 1, col: 0 });
	assert.deepEqual(t.moveCell(rows, 1, 1, 1), { rows: [...rows, ['', '']], row: 2, col: 0 });
	assert.deepEqual(t.moveCell(rows, 1, 0, -1), { rows, row: 0, col: 1 });
	assert.deepEqual(t.moveCell(rows, 0, 0, -1), { rows, row: 0, col: 0 });
	assert.deepEqual(t.moveCell(rows, 0, 9, 1), { rows, row: 1, col: 0 }); // caret past the last separator
});

test('the caret stays at the same spot of its cell when the line is redrawn', () => {
	const before = '| Alfa | ok | prima riga';
	const after = '| Alfa           | ok    | prima riga |';
	assert.equal(t.carryOffset(before, 4, after), 4); // "Al|fa"
	assert.equal(t.carryOffset(before, 10, after), 20); // "o|k"
	assert.equal(t.carryOffset(before, before.length, after), 37); // end of "prima riga"
	assert.equal(t.carryOffset('| Alfa      | ok |', 9, '| Alfa | ok  |'), 6); // padding collapses to the end of the text
});
