// Loudness of an AAC-LC frame without a full decoder: it reads the spectrum and adds up its energy, which equals the energy of the sound.
// Mono (or the first channel). ES5, for the TV's browser engine. Needs aac-tables.js.
var Aac = (function () {
var exports = {}, tables = AAC_TABLES;

// Each code book as a binary tree in one array: node*2+bit gives the next node, or -(value+1) at a leaf.
var TREES = tables.BOOKS.map(function (book) {
	var tree = [0, 0];
	book[0].forEach(function (code, value) {
		var node = 0, bit, i;
		for (i = book[1][value] - 1; i > 0; i--) {
			bit = node * 2 + (code >> i & 1);
			if (!tree[bit]) { tree[bit] = tree.length / 2; tree.push(0, 0); }
			node = tree[bit];
		}
		tree[node * 2 + (code & 1)] = -(value + 1);
	});
	return tree;
});
var POWER = []; // |q|^(8/3): the energy of a quantised value
for (var q = 0; q < 8192; q++) POWER[q] = Math.pow(q, 8 / 3);

var data, position, end;
function bits(count) {
	var value = 0;
	if (position + count > end) throw new Error('the audio frame is cut short');
	while (count--) { value = value * 2 + (data[position >> 3] >> (7 - (position & 7)) & 1); position++; }
	return value;
}
function code(tree) {
	var node = 0;
	do {
		if (position >= end) throw new Error('the audio frame is cut short');
		node = tree[node * 2 + (data[position >> 3] >> (7 - (position & 7)) & 1)];
		position++;
	} while (node > 0);
	return -node - 1;
}
function escaped(value) { // code book 11: 16 means that a larger number follows
	var size = 4;
	if (value !== 16) return value;
	while (bits(1)) size++;
	if (size > 12) throw new Error('bad audio value');
	return (1 << size) + bits(size);
}
// Energy of one band before scaling
function band(book, count) {
	var tree = TREES[book], sum = 0, value, a, b, c, d, i, step = book < 5 ? 4 : 2;
	for (i = 0; i < count; i += step) {
		value = code(tree);
		if (book < 5) {
			a = value / 27 | 0; b = (value / 9 | 0) % 3; c = (value / 3 | 0) % 3; d = value % 3;
			if (book < 3) { a = Math.abs(a - 1); b = Math.abs(b - 1); c = Math.abs(c - 1); d = Math.abs(d - 1); }
			else bits((a ? 1 : 0) + (b ? 1 : 0) + (c ? 1 : 0) + (d ? 1 : 0)); // signs
			sum += POWER[a] + POWER[b] + POWER[c] + POWER[d];
		} else {
			if (book < 7) { a = Math.abs((value / 9 | 0) - 4); b = Math.abs(value % 9 - 4); }
			else {
				d = book < 9 ? 8 : book < 11 ? 13 : 17;
				a = value / d | 0; b = value % d;
				bits((a ? 1 : 0) + (b ? 1 : 0));
				if (book === 11) { a = escaped(a); b = escaped(b); }
			}
			sum += POWER[a] + POWER[b];
		}
	}
	return sum;
}
// One channel; returns its mean square, where 1 is full scale
function channel(rate) {
	var gain = bits(8), short, maxBand, groups = [1], edges, i, g, s, k, n, sum = 0;
	bits(1);
	short = bits(2) === 2;
	bits(1);
	if (short) {
		maxBand = bits(4);
		for (i = 0; i < 7; i++) { if (bits(1)) groups[groups.length - 1]++; else groups.push(1); }
	} else {
		maxBand = bits(6);
		if (bits(1)) throw new Error('not AAC-LC');
	}
	edges = (short ? tables.SHORT : tables.LONG)[rate];
	if (maxBand > edges.length - 1) throw new Error('bad audio frame');
	var books = [], scales = [], size = short ? 3 : 5, length, part, book;
	for (g = 0; g < groups.length; g++) { // which code book each band uses
		books[g] = [];
		while (books[g].length < maxBand) {
			book = bits(4);
			length = 0;
			do { part = bits(size); length += part; } while (part === (1 << size) - 1);
			if (book === 12 || !length || books[g].length + length > maxBand) throw new Error('bad audio frame');
			while (length--) books[g].push(book);
		}
	}
	var scale = gain, noise = gain - 90, firstNoise = true;
	for (g = 0; g < groups.length; g++) {
		scales[g] = [];
		for (s = 0; s < maxBand; s++) {
			book = books[g][s];
			if (book === 13) {
				noise += firstNoise ? bits(9) - 256 : code(TREES[0]) - 60;
				firstNoise = false;
				scales[g][s] = noise;
			} else if (book > 13) code(TREES[0]); // stereo position
			else if (book) { scale += code(TREES[0]) - 60; scales[g][s] = scale; }
		}
	}
	if (bits(1)) { n = bits(2); bits(6); for (i = 0; i <= n; i++) bits(9); } // pulses: too small to matter
	if (bits(1)) for (i = 0; i < (short ? 8 : 1); i++) { // noise shaping: keeps the energy nearly the same
		n = bits(short ? 1 : 2);
		if (!n) continue;
		var fine = bits(1);
		while (n--) {
			bits(short ? 4 : 6);
			k = bits(short ? 3 : 5);
			if (k) { bits(1); s = 3 + fine - bits(1); while (k--) bits(s); }
		}
	}
	if (bits(1)) throw new Error('not AAC-LC');
	for (g = 0; g < groups.length; g++) for (s = 0; s < maxBand; s++) {
		book = books[g][s];
		if (!book || book > 13) continue;
		if (book === 13) sum += Math.pow(2, scales[g][s] / 2) * groups[g];
		else sum += band(book, (edges[s + 1] - edges[s]) * groups[g]) * Math.pow(2, (scales[g][s] - 100) / 2);
	}
	return sum / (2 * 1024 * (short ? 128 : 1024)) / (32768 * 32768);
}

// frame: one raw AAC frame, rate: its sample rate index. Returns the loudness in dB below full scale, or null if the frame can't be read.
exports.level = function (frame, rate) {
	var kind, count, align;
	data = frame; position = 0; end = frame.length * 8;
	try {
		for (;;) {
			kind = bits(3);
			if (kind === 0 || kind === 3) { bits(4); return Math.max(-120, 10 * Math.log(channel(rate) + 1e-12) / Math.LN10); }
			if (kind === 6) { count = bits(4); if (count === 15) count += bits(8) - 1; position += count * 8; } // filler
			else if (kind === 4) { // extra data
				bits(4); align = bits(1);
				count = bits(8); if (count === 255) count += bits(8);
				if (align) position = position + 7 & ~7;
				position += count * 8;
			} else return null; // stereo and others: this camera sends mono
		}
	} catch (e) { return null; }
};
// A silent mono frame: one channel without any bands, then the end mark
exports.SILENCE = new Uint8Array([0, 0, 0, 7]);
// The same frame, made longer with filler, which decoders leave out. A frame that is long enough or does not end as expected stays as it is.
exports.pad = function (frame, size) {
	var last = frame.length - 1, bit = 0, at, room, count, out, i;
	while (last >= 0 && !frame[last]) last--;
	if (last < 0) return frame;
	while (!(frame[last] >> bit & 1)) bit++;
	at = last * 8 + 5 - bit; // the end mark, three set bits, begins here
	room = size * 8 - at - 3;
	if (at < 0 || room < 7) return frame;
	for (i = 0; i < 3; i++) if (!(frame[at + i >> 3] >> 7 - (at + i & 7) & 1)) return frame;
	out = new Uint8Array(size);
	out.set(frame.subarray(0, (at >> 3) + 1)); out[at >> 3] &= 0xff00 >> (at & 7);
	function put(value, n) { while (n--) { if (value >> n & 1) out[at >> 3] |= 128 >> (at & 7); at++; } }
	while (room >= 7) {
		put(6, 3);
		if (room >= 135) { count = Math.min(269, room - 15 >> 3); put(15, 4); put(count - 14, 8); room -= 15 + count * 8; }
		else { count = Math.min(14, room - 7 >> 3); put(count, 4); room -= 7 + count * 8; }
		for (i = 0; i < count; i++) put(i ? 0xa5 : 0, 8);
	}
	put(7, 3);
	return out;
};
return exports;
}());
