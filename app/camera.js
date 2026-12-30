// Reads the camera's live mp4 stream, in the background thread or in the page (see thread.js), and writes it again as small mp4 pieces for the TV's player (see player.js).
// On the way it measures the sound, replaces sound below the user's line with silence, and corrects the picture's clock.
// ES5 only: the TV's browser engine dates from about 2013. Needs aac-level.js. All media times are in 1/90000 s.
var Camera = (function () {
	var QUIET_DB = -70, LOUD_DB = -10;     // these loudnesses are 0 and 100 on the graph
	var HOLD = 5 * 90000;                  // keep playing this long after the sound falls below the line
	var READ_MS = 250;                     // look for new data this often
	var RENEW_BYTES = 4 * 1024 * 1024;     // the engine keeps everything a request has received: take a new one after this much (twice as much if it is packed, see WIDE),
	var RENEW_MS = 9000;                   // but not sooner than this, unless it is twice as much: a Full HD stream brings 4 MB in under 5 s
	var JOIN_MS = 6000;                    // if two connections do not show the same frames by then, change over without them
	var SILENT_MS = 3000, FIRST_MS = 6000; // no picture for this long: connect again
	var TEST_MS = 8000;                    // how long a new address may take to show a picture
	var LAG_MS = 3000;                     // the network is this far behind the camera: connect again, to be live again
	var GOAL_MS = 1800, GOAL_MOST_MS = 4000; // how much video the player should have in reserve, see late()
	// WIDE: let the engine put two bytes into each letter (as UTF-16) instead of one. That halves the work of reading and the memory. The TV's engine
	// passes every pair on as it is. Today's browsers replace some, so they get one byte per letter, and so does an engine where it turns out not to work.
	var wide = !!window.WebKitMediaSource && !window.MediaSource, proven = false;
	// The TV's player keeps 2 MB of the sound it has played, in an index with an entry for every frame marked as complete. Once that is full, it walks through
	// the whole index for every old frame it deletes. Silence of 4 bytes a frame made the index endless, and the first real sound after it, which needs the room
	// of 60 silent frames, stopped the page for 20 to 40 s. So there every frame gets this size (the most that is allowed for mono), and only the first one of a
	// piece is marked. Measured on the TV with 2 MB full: 0.02 s at most.
	var SOUND_BYTES = 768;
	var SAME = 3;                          // so many equal frames in a row prove that two connections are at the same place

	function clock() { // ms that only go forwards. The TV's date starts in 1970 and may jump
		var p = window.performance, f = p && (p.now || p.webkitNow);
		return f ? f.call(p) : new Date().getTime();
	}

	// ---- mp4: reading ----
	function u16(d, i) { return d[i] << 8 | d[i + 1]; }
	function u32(d, i) { return d[i] * 16777216 + (d[i + 1] << 16 | d[i + 2] << 8 | d[i + 3]); }
	function name(d, i) { return String.fromCharCode(d[i], d[i + 1], d[i + 2], d[i + 3]); }
	function find(data, wanted, from, to) { // the first box with this name; returns [start of contents, end]
		var size;
		while (from + 8 <= to) {
			size = u32(data, from);
			if (size < 8 || from + size > to) return null;
			if (name(data, from + 4) === wanted) return [from + 8, from + size];
			from += size;
		}
		return null;
	}
	function inside(data, names, from, to) {
		var box = [from, to];
		names.split('/').forEach(function (one) { if (box) box = find(data, one, box[0], box[1]); });
		return box;
	}
	function copy(data, from, to) { return new Uint8Array(data.subarray(from, to)); }
	function hex(value) { return (value < 16 ? '0' : '') + value.toString(16); }
	function readTracks(data) { // the contents of "moov"
		var tracks = {}, at = 0, box, id, track, entry, i, size, from, to, tag, length, header = find(data, 'mvhd', 0, data.length);
		while (at + 8 <= data.length) {
			size = u32(data, at);
			if (size < 8) break;
			if (name(data, at + 4) === 'trak') {
				from = at + 8; to = at + size;
				box = find(data, 'tkhd', from, to); id = u32(data, box[0] + (data[box[0]] ? 20 : 12));
				box = inside(data, 'mdia/mdhd', from, to);
				track = { id: id, scale: u32(data, box[0] + (data[box[0]] ? 20 : 12)), trak: copy(data, at, to), mvhd: copy(data, header[0] - 8, header[1]) };
				box = inside(data, 'mdia/minf/stbl/stsd', from, to);
				if ((entry = find(data, 'avc1', box[0] + 8, box[1]))) {
					box = find(data, 'avcC', entry[0] + 78, entry[1]);
					track.video = true; track.setup = copy(data, box[0], box[1]);
					track.type = 'video/mp4; codecs="avc1.' + hex(data[box[0] + 1]) + hex(data[box[0] + 2]) + hex(data[box[0] + 3]) + '"';
					track.width = u16(data, entry[0] + 24); track.height = u16(data, entry[0] + 26);
				} else if ((entry = find(data, 'mp4a', box[0] + 8, box[1]))) {
					box = find(data, 'esds', entry[0] + 28, entry[1]);
					i = box[0] + 4;
					while (i < box[1]) { // descriptors: 3 holds 4, 4 holds 5, 5 is the sound's setup
						tag = data[i++]; length = 0;
						do length = length << 7 | data[i] & 127; while (data[i++] & 128);
						if (tag === 3) i += 3; else if (tag === 4) i += 13; else if (tag === 5) break; else i += length;
					}
					track.audio = true; track.setup = copy(data, box[0], box[1]);
					track.kind = data[i] >> 3; track.rate = (data[i] & 7) << 1 | data[i + 1] >> 7; track.channels = data[i + 1] >> 3 & 15;
					if (track.kind !== 2 || track.rate > 12) throw new Error('unexpected sound format');
					track.type = 'audio/mp4; codecs="mp4a.40.2"';
				}
				tracks[id] = track;
			}
			at += size;
		}
		if ((box = find(data, 'mvex', 0, data.length))) for (from = box[0], to = box[1]; (box = find(data, 'trex', from, to)); from = box[1]) { // usual values of a sample
			id = u32(data, box[0] + 4);
			if (tracks[id]) tracks[id].usual = { duration: u32(data, box[0] + 12), size: u32(data, box[0] + 16), flags: u32(data, box[0] + 20) };
		}
		return tracks;
	}
	function readFragment(data, tracks) { // the contents of "moof": where each sample is in the "mdat" that follows
		var samples = [], at = 0, size, box, id, time, flags, count, offset, i, usual, one, first, shift;
		function number() { i += 4; return u32(data, i - 4); }
		while (at + 8 <= data.length) {
			size = u32(data, at);
			if (size < 8) break;
			if (name(data, at + 4) === 'traf') {
				box = find(data, 'tfhd', at + 8, at + size); id = u32(data, box[0] + 4);
				if (!tracks || !tracks[id]) { at += size; continue; }
				usual = tracks[id].usual || { duration: 0, size: 0, flags: 0 };
				flags = u32(data, box[0]) & 0xffffff; i = box[0] + 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0);
				usual = { duration: flags & 8 ? number() : usual.duration, size: flags & 16 ? number() : usual.size, flags: flags & 32 ? number() : usual.flags };
				box = find(data, 'tfdt', at + 8, at + size);
				time = data[box[0]] ? u32(data, box[0] + 4) * 4294967296 + u32(data, box[0] + 8) : u32(data, box[0] + 4);
				box = find(data, 'trun', at + 8, at + size);
				flags = u32(data, box[0]) & 0xffffff; count = u32(data, box[0] + 4); i = box[0] + 8;
				offset = flags & 1 ? number() - data.length - 16 : 0; // from the start of "moof" to the contents of "mdat"
				first = flags & 4 ? number() : null;
				while (count-- > 0) {
					one = { duration: flags & 0x100 ? number() : usual.duration, size: flags & 0x200 ? number() : usual.size, flags: flags & 0x400 ? number() : first !== null ? first : usual.flags };
					shift = flags & 0x800 ? number() | 0 : 0;
					first = null;
					samples.push({ id: id, time: time + shift, at: offset, size: one.size, key: !(one.flags & 0x10000), extra: 0 });
					time += one.duration; offset += one.size;
				}
			}
			at += size;
		}
		return samples;
	}

	// ---- mp4: writing ----
	function n32(v) { v = Math.floor(v); return [Math.floor(v / 16777216) & 255, v >> 16 & 255, v >> 8 & 255, v & 255]; }
	function box(kind) { // the other arguments are arrays or Uint8Arrays
		var size = 8, i, at = 8, out;
		for (i = 1; i < arguments.length; i++) size += arguments[i].length;
		out = new Uint8Array(size); out.set(n32(size), 0);
		for (i = 0; i < 4; i++) out[4 + i] = kind.charCodeAt(i);
		for (i = 1; i < arguments.length; i++) { out.set(arguments[i], at); at += arguments[i].length; }
		return out;
	}
	function join(parts) { // to one Uint8Array
		var size = 0, at = 0, out;
		parts.forEach(function (p) { size += p.length; });
		out = new Uint8Array(size);
		parts.forEach(function (p) { out.set(p, at); at += p.length; });
		return out;
	}
	var FTYP = box('ftyp', [105, 115, 111, 53, 0, 0, 2, 0, 105, 115, 111, 53, 105, 115, 111, 54, 109, 112, 52, 49]); // iso5: iso5 iso6 mp41
	function setupOf(tracks) { // what a player needs before the first piece
		var parts = tracks.map(function (t) { return t.trak; }), rules = tracks.map(function (t) { return box('trex', n32(0), n32(t.id), n32(1), n32(0), n32(0), n32(0)); });
		return join([FTYP, box.apply(null, ['moov', tracks[0].mvhd].concat(parts, [box.apply(null, ['mvex'].concat(rules))]))]);
	}
	var pieces = 0;
	// lists: [{ track, start, frames: [{ data, length, key }] }]; start and length count in the track's own scale
	function pieceOf(lists) {
		var data = [], places = [], trafs, moof, at = 0, i;
		function build(before) {
			trafs = lists.map(function (one, n) {
				var table = [];
				one.frames.forEach(function (f, i) { table.push(n32(f.length), n32(f.data.length), n32(f.key || Camera.mark && !i ? 0x02000000 : 0x01010000)); });
				table = Array.prototype.concat.apply([], table);
				return box('traf', box('tfhd', n32(0x020000), n32(one.track.id)), box('tfdt', n32(0x01000000), n32(one.start / 4294967296), n32(one.start % 4294967296)),
					box('trun', n32(0x000701), n32(one.frames.length), n32(before + places[n]), table));
			});
			return box.apply(null, ['moof', box('mfhd', n32(0), n32(pieces))].concat(trafs));
		}
		// The TV's player refuses a piece that does not begin with a complete picture (it checks only this mark). The camera sends one every 4 s, too seldom.
		// So the first picture of every piece is marked as complete there. The decoder still gets every picture in order. Sound: see SOUND_BYTES.
		lists.forEach(function (one) { places.push(at); one.frames.forEach(function (f) { data.push(f.data); at += f.data.length; }); });
		pieces++;
		moof = build(build(0).length + 8);
		data.unshift(moof, box('mdat'));
		data[1].set(n32(at + 8), 0);
		return join(data);
	}

	// ---- one connection ----
	// events: take(track, sample, data) for every frame, done() after each look at the data, fail(trouble, detail) when it ends
	var number = 0;
	function Link(address, events) {
		var me = this, xhr = new XMLHttpRequest();
		me.began = clock(); me.bytes = 0; me.tracks = null; me.samples = []; me.head = new Uint8Array(8); me.box = null; me.filled = 0; me.extra = 0; me.events = events; me.over = false; me.answered = false;
		me.xhr = xhr; me.wide = wide; me.letters = 0; me.odd = 0;
		xhr.onreadystatechange = function () {
			if (me.over || xhr.readyState < 2) return;
			if (!me.answered && xhr.status) {
				if (xhr.status !== 200) return me.fail(xhr.status === 401 || xhr.status === 403 ? 'refused' : 'path', 'it answered ' + xhr.status);
				me.answered = true;
				if (xhr.readyState < 4) { xhr.onreadystatechange = null; return; } // it would be called for every packet. From here on look() is enough
			}
			if (xhr.readyState === 4) { me.look(); me.fail(me.answered ? 'ended' : 'unreachable'); }
		};
		try {
			// The number makes every request different: some browsers let two equal requests wait for each other
			xhr.open('GET', address + (address.indexOf('?') < 0 ? '?' : '&') + 'n=' + Math.floor(new Date().getTime() / 1000) % 1000000 + '-' + number++, true);
			xhr.overrideMimeType('text/plain; charset=' + (me.wide ? 'utf-16le' : 'x-user-defined'));
			xhr.send(null);
		} catch (e) { setTimeout(function () { me.fail('unreachable', e.name); }, 0); }
		me.timer = setInterval(function () { me.look(); }, READ_MS);
	}
	Link.prototype.close = function () {
		var xhr = this.xhr;
		if (this.over) return;
		this.over = true; clearInterval(this.timer);
		xhr.onreadystatechange = null; this.xhr = null; this.box = null; this.samples = [];
		try { xhr.abort(); } catch (e) {}
	};
	Link.prototype.fail = function (trouble, detail) {
		if (this.over) return;
		this.close();
		if (this.wide && !proven && (trouble === 'novideo' || trouble === 'silent' && this.bytes)) { wide = false; this.again = true; } // perhaps only because of WIDE: try once more without it
		this.events.fail(trouble, detail || '');
	};
	Link.prototype.look = function () { // take what has arrived since the last time
		var text, chunk, i, n, from = this.letters, ended;
		if (this.over || !this.answered) return;
		try { ended = this.xhr.readyState === 4; text = this.xhr.responseText; } catch (e) { return; }
		n = text.length - from;
		if (n > 0) {
			chunk = this.wide ? new Uint16Array(n) : new Uint8Array(n);
			for (i = 0; i < n; i++) chunk[i] = text.charCodeAt(from + i); // the array keeps only the lower byte, or both
			this.letters += n;
			if (this.wide) { if (from < 50000) for (i = 0; i < n; i++) if (chunk[i] === 0xfffd) this.odd++; chunk = new Uint8Array(chunk.buffer); }
			this.bytes += chunk.length;
			try { if (this.odd > 100) throw new Error('replaced letters'); this.receive(chunk); } catch (e) { return this.fail('novideo', e.message); }
		}
		if (!this.over) this.events.done();
		if (!this.over && ended) this.fail('ended');
	};
	Link.prototype.receive = function (chunk) { // cut the stream into boxes: 8 bytes of size and name, then the contents
		var me = this, at = 0, take, size, into, i, s, track;
		while (at < chunk.length && !me.over) {
			into = me.box || me.head;
			take = Math.min(into.length - me.filled, chunk.length - at);
			into.set(chunk.subarray(at, at + take), me.filled);
			me.filled += take; at += take;
			if (me.filled < into.length) return;
			me.filled = 0;
			if (!me.box) {
				size = u32(me.head, 0); me.name = name(me.head, 4);
				if (size < 8 || size > 8 * 1024 * 1024) throw new Error('bad size');
				if (size > 8) { me.box = new Uint8Array(size - 8); continue; }
				me.box = new Uint8Array(0);
			}
			into = me.box; me.box = null;
			if (me.name === 'moov') me.tracks = readTracks(into);
			else if (me.name === 'moof') { me.samples = readFragment(into, me.tracks); me.extra = into.length + 16; }
			else if (me.name === 'mdat') {
				s = me.samples; me.samples = [];
				for (i = 0; i < s.length && !me.over; i++) {
					track = me.tracks && me.tracks[s[i].id];
					if (!track || !track.video && !track.audio || s[i].at < 0 || s[i].at + s[i].size > into.length) continue;
					s[i].extra = i ? 0 : me.extra; // the boxes around it, for the bandwidth
					if (me.wide && track.video) proven = true;
					me.events.take(track, s[i], into.subarray(s[i].at, s[i].at + s[i].size));
				}
			}
		}
	};

	// ---- the address ----
	// Checks what the user typed. Returns the address, or throws an Error with a sentence for the user.
	function understand(typed) {
		var text = String(typed || '').replace(/\s+/g, ''), m, host, port;
		if (!text) throw new Error('The address is empty.');
		if (text.length > 1000) throw new Error('The address is too long.');
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !/^http:\/\//i.test(text)) throw new Error('Only addresses that start with http:// work.');
		text = text.replace(/^(http:\/\/)?/i, 'http://');
		m = /^http:\/\/([^\/?#:]+)(?::(\d{1,5}))?(\/[A-Za-z0-9._~\/%!$&'()*+,;=:@?-]*)$/.exec(text);
		if (!m) throw new Error('The address is not valid. It looks like http://192.168.1.20:8080/ch0.mp4?token=...');
		host = m[1]; port = m[2] === undefined ? 80 : Number(m[2]);
		if (!/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(host) || host.indexOf('..') >= 0 || port < 1 || port > 65535 ||
			/^[0-9.]+$/.test(host) && !/^(\d|[1-9]\d|1\d\d|2[0-4]\d|25[0-5])(\.(\d|[1-9]\d|1\d\d|2[0-4]\d|25[0-5])){3}$/.test(host)) throw new Error('The camera\'s name or number in the address is not valid.');
		return text;
	}
	var TROUBLE = {
		unset: 'No camera address has been set', unreachable: 'The camera cannot be reached', refused: 'The camera refused the token', path: 'The camera has no video at this address',
		novideo: 'There is no video at this address', silent: 'No picture from the camera', nosound: 'No sound from the camera', ended: 'The camera ended the video'
	};
	function test(address, done) { // done(null) once a picture arrives, or done(trouble). Returns a function that stops the test
		var over = false, link, timer, events;
		function finish(trouble) { if (over) return; over = true; clearTimeout(timer); link.close(); done(trouble); }
		events = { done: function () {}, take: function (track) { if (track.video) finish(null); }, fail: function (trouble) { if (link.again && !over) link = new Link(address, events); else finish(trouble === 'ended' ? 'novideo' : trouble); } };
		link = new Link(address, events);
		timer = setTimeout(function () { finish(link.answered ? 'novideo' : 'unreachable'); }, TEST_MS);
		return function () { if (!over) { over = true; clearTimeout(timer); link.close(); } };
	}

	// ---- the camera ----
	// on: setup(tracks) before the first piece and whenever the format changes, piece(kind, bytes), level(0-100, when), log(text)
	function Camera(address, gate, on, options) {
		var me = this;
		me.address = address; me.gate = gate; me.on = on; me.together = !!(options && options.together); // together: picture and sound in one piece
		me.link = null; me.next = null; me.closed = false;
		me.trouble = ''; me.detail = ''; me.lastPicture = -1; me.lastSound = -1; me.retryAt = 0; me.failed = 0;
		me.joined = 0; me.jumped = 0; me.pictures = 0; me.filler = 0; me.dropped = 0; // counters, for tests
		me.tracks = null; me.last = { video: [], audio: [] }; me.end = 0;
		me.openUntil = -1; me.playing = true; me.recent = []; me.keyGap = 0; me.gaps = [];
		me.out = { skip: 0, from: -1, until: -1, cut: 0, lastKey: -1, gap: 0, held: null, nextSound: null, video: [], audio: [], videoStart: 0, audioStart: 0 };
		me.goal = GOAL_MS; me.raised = clock(); me.rest = 0; me.skipped = -1e9; me.smooth = null; me.skips = 0;
		me.timer = setInterval(function () { me.watch(); }, READ_MS);
		me.connect();
	}
	var P = Camera.prototype;
	P.log = function (text) { if (this.on.log) this.on.log(text); }; // never log addresses: they hold the camera's token
	P.open = function () {
		var me = this, link;
		link = new Link(me.address, {
			take: function (track, s, data) { if (link === me.link) me.take(link, track, s, data); else if (link === me.next) link.waiting.push([track, s, data]); },
			done: function () { if (me.next) me.tryJoin(); if (link === me.link) me.flush(); },
			fail: function (trouble, detail) { me.lost(link, trouble, detail); }
		});
		link.waiting = []; link.early = []; link.heard = null; link.shift = null; link.pictured = 0; link.off = 0;
		return link;
	};
	P.connect = function () {
		if (!this.address) { this.trouble = 'unset'; return; }
		this.best = null; this.offset = null;
		this.link = this.open();
	};
	P.close = function () { this.closed = true; clearInterval(this.timer); if (this.link) this.link.close(); if (this.next) this.next.close(); this.link = this.next = null; };
	P.lost = function (link, trouble, detail) {
		var next;
		if (this.closed) return;
		if (link === this.next) { this.next = null; this.log('renewing failed: ' + trouble); this.renewAt = clock() + 3000; return; }
		if (link !== this.link) return;
		link.close(); this.link = null;
		if (this.next) { // the next one is already here
			next = this.next; this.next = null; this.changeOver(next);
			return;
		}
		this.failed++;
		this.retryAt = clock() + (link.again ? 0 : this.failed > 1 ? 2000 : 1000);
		if (trouble !== this.trouble) this.log(TROUBLE[trouble] + (detail ? ' (' + detail + ')' : ''));
		this.trouble = trouble; this.detail = detail;
	};
	P.drop = function (ms) { // for tests: lose the connection for a while
		if (this.next) { this.next.close(); this.next = null; }
		if (this.link) { this.link.close(); this.link = null; }
		this.trouble = 'ended'; this.retryAt = clock() + ms;
	};
	function hasSound(tracks) { for (var id in tracks) if (tracks[id].audio) return true; return false; }
	P.watch = function () {
		var time = clock(), link = this.link, most;
		if (this.closed) return;
		if (!link) { if (this.address && time >= this.retryAt) this.connect(); return; }
		if (time - Math.max(this.lastPicture, link.began) > (link.answered && this.lastPicture > link.began ? SILENT_MS : FIRST_MS)) return link.fail(link.answered ? 'silent' : 'unreachable');
		// Without its sound the player stops the picture too. A new connection may bring the sound back
		if (hasSound(link.tracks) && time - Math.max(this.lastSound, link.began) > FIRST_MS) return link.fail('nosound');
		if (this.next && time - this.next.began > JOIN_MS) {
			if (!this.next.waiting.length) { this.next.close(); this.next = null; this.renewAt = time + 3000; this.log('renewing took too long'); }
			else { link.close(); link = this.next; this.next = null; this.changeOver(link); return; }
		}
		if (this.lag() > LAG_MS) { this.log('the network fell ' + Math.round(this.lag() / 1000) + ' s behind, connecting again'); link.close(); this.link = null; if (this.next) { this.next.close(); this.next = null; } this.retryAt = 0; return; }
		most = link.wide ? 2 : 1;
		if (!this.next && link.bytes > 4 * most * RENEW_BYTES) return link.fail('ended', 'it could not be renewed'); // rather a short break than no memory left
		if (!this.next && link.bytes > most * RENEW_BYTES && (time - link.began > most * RENEW_MS || link.bytes > 2 * most * RENEW_BYTES) && !link.early && time >= (this.renewAt || 0)) this.next = this.open();
	};
	// Two connections show the same frames, byte for byte, but with different times. Find the last frames of the old one in the new one.
	function equal(a, b) { var i; if (a.length !== b.length) return false; for (i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
	function place(last, waiting, video) { // returns the position in "waiting" of the newest frame we already have, or -1
		var list = [], i, k;
		if (last.length < SAME) return -1;
		waiting.forEach(function (w, n) { if (!!w[0].video === video) list.push(n); });
		for (i = list.length - 1; i >= SAME - 1; i--) {
			for (k = 0; k < SAME && equal(last[last.length - 1 - k].data, waiting[list[i - k]][2]); k++);
			if (k === SAME) return list[i];
		}
		return -1;
	}
	P.tryJoin = function () {
		var next = this.next, last = this.last, picture, sound = -2, w, me = this;
		if (!this.link || this.link.early) return;
		picture = place(last.video, next.waiting, true);
		if (picture < 0) return;
		if (last.audio.length) { sound = place(last.audio, next.waiting, false); if (sound < 0) return; }
		if (!sameFormat(this.tracks, next.tracks)) return;
		w = next.waiting[picture]; next.pictured = ticks(w); next.shift = next.pictured - last.video[SAME - 1].time;
		if (sound >= 0) { w = next.waiting[sound]; next.heard = last.audio[SAME - 1].time; next.off = next.heard - ticks(w); } else next.off = this.link.off;
		next.early = null;
		this.link.close(); this.link = next; this.next = null; this.joined++;
		w = next.waiting; next.waiting = [];
		w.forEach(function (one, n) { if (n > (one[0].video ? picture : sound)) me.take(next, one[0], one[1], one[2]); });
		this.flush();
	};
	P.changeOver = function (next) { // no common frames: go on with the newest complete picture of the new one, since the older ones have been shown already
		var me = this, w = next.waiting, from = w.length - 1;
		while (from > 0 && !(w[from][0].video && w[from][1].key)) from--;
		this.link = next; this.jumped++; this.best = null; this.offset = null; next.waiting = [];
		w.slice(from).forEach(function (one) { if (me.link === next) me.take(next, one[0], one[1], one[2]); });
		this.flush();
	};
	function ticks(w) { return w[1].time * 90000 / w[0].scale; }
	function sameFormat(a, b) {
		var id, n = 0;
		if (!a || !b) return false;
		for (id in b) if (b[id].type) { n++; if (!a[id] || a[id].scale !== b[id].scale || a[id].type !== b[id].type || !equal(a[id].setup, b[id].setup)) return false; }
		for (id in a) if (a[id].type) n--;
		return n === 0;
	}
	// The camera's pictures have times that run about 1.7 % faster than its sound, and only the sound agrees with the real time. Played like that, the
	// picture falls behind by a second every minute. So move each picture to the time of the sound that arrives with it, gently, without jumps.
	P.pictureTime = function (link, time) {
		var from = link.heard === null ? clock() * 90 + link.off : link.heard, step = (time - from - link.shift) * 0.02, most = Math.max(0, time - link.pictured) * 0.2;
		link.shift += Math.max(-most, Math.min(most, step));
		link.pictured = time;
		return time - link.shift;
	};
	P.take = function (link, track, s, data) {
		var early = link.early, time = s.time * 90000 / track.scale, me = this, first, from;
		if (early) { // a new connection: wait for the first complete picture, and then a moment for the first sound
			if (track.video && (early.length || s.key)) { if (!early.length) link.waited = clock(); early.push([track, s, data]); }
			if (track.audio) link.heard = time;
			if (!early.length || !track.audio && clock() - link.waited < 1000) return;
			link.early = null;
			first = ticks(early[0]); link.pictured = ticks(early[early.length - 1]);
			from = track.audio ? time - (link.pictured - first) : 0; // when the first picture was, on the sound's clock
			// Everything goes on right after what was sent before, so the player never sees a gap
			link.off = me.end - (track.audio ? from : clock() * 90 - (link.pictured - first));
			if (!track.audio) link.heard = null;
			link.shift = link.pictured - (track.audio ? time + link.off : clock() * 90 + link.off);
			if (!sameFormat(me.tracks, link.tracks)) me.begin(link.tracks);
			me.last = { video: [], audio: [] };
			if (track.audio) link.heard = time + link.off;
			early.forEach(function (one) { me.picture(link, one[0], one[1], one[2]); });
			if (track.video) return;
		}
		if (track.video) this.picture(link, track, s, data);
		else { time += link.off; link.heard = time; this.sound(track, time, s, data); }
	};
	P.begin = function (tracks) {
		var id, list = [], o = this.out;
		for (id in tracks) if (tracks[id].type) list.push(tracks[id]);
		list.sort(function (a, b) { return a.video ? -1 : b.video ? 1 : 0; });
		this.tracks = tracks; this.list = list;
		o.held = null; o.video = []; o.audio = []; o.nextSound = null;
		this.on.setup(this.together ? [{ kind: 'both', type: 'video/mp4; codecs="' + list.map(function (t) { return /"(.*)"/.exec(t.type)[1]; }).join(', ') + '"', data: setupOf(list) }] :
			list.map(function (t) { return { kind: t.video ? 'video' : 'audio', type: t.type, data: setupOf([t]) }; }), list[0].width, list[0].height);
	};
	function remember(list, time, data) { list.push({ time: time, data: data }); if (list.length > SAME) list.shift(); }
	P.count = function (time, s, video) { this.recent.push({ time: time, at: clock(), bytes: s.size + s.extra, video: video }); };
	P.picture = function (link, track, s, data) {
		var time = this.pictureTime(link, s.time * 90000 / track.scale), arrived = clock(), behind, last = this.last.video[this.last.video.length - 1];
		if (last && time <= last.time) time = last.time + 900; // never backwards
		remember(this.last.video, time, data);
		this.count(time, s, true);
		if (s.key) { // every new connection makes the camera send one more complete picture, so the usual distance is the longest of the last few
			if (this.keyTime !== undefined && time > this.keyTime) { this.gaps.push(time - this.keyTime); if (this.gaps.length > 4) this.gaps.shift(); this.keyGap = Math.max.apply(null, this.gaps); }
			this.keyTime = time;
		}
		this.end = Math.max(this.end, time + (last ? Math.min(9000, time - last.time) : 6000)); this.lastPicture = arrived; this.pictures++; this.failed = 0;
		// How much later than the camera's own clock says do pictures arrive, compared with the best moment so far? Allow 1 % for clocks that differ.
		behind = arrived - time / 90;
		if (this.best === null || behind < this.best) this.best = behind; else this.best += (arrived - this.arrived) * 0.01;
		this.arrived = arrived; this.behind = Math.max(0, behind - this.best);
		if (this.trouble && (this.trouble !== 'nosound' || !hasSound(this.tracks))) this.fine();
		this.send(true, track, time, data, s.key);
	};
	P.fine = function () { this.trouble = this.detail = ''; this.log('live again'); };
	P.lag = function () { return this.best === null || !this.link ? 0 : this.behind || 0; };
	P.sound = function (track, time, s, data) {
		var level = Aac.level(data, track.rate), now = clock();
		remember(this.last.audio, time, data);
		this.lastSound = now; if (this.trouble === 'nosound') this.fine();
		this.count(time, s, false);
		this.end = Math.max(this.end, time + 1024 * 90000 / track.scale);
		if (level !== null) {
			level = Math.max(0, Math.min(100, (level - QUIET_DB) / (LOUD_DB - QUIET_DB) * 100));
			if (this.best !== null && (this.offset === null || Math.abs(this.offset - this.best) > 1000)) this.offset = this.best;
			if (this.on.level) this.on.level(level, this.offset === null ? now : Math.min(now, time / 90 + this.offset)); // when the camera heard it, not when it arrived
		}
		// If the level is unknown, let the sound through.
		if (level === null || this.gate === 0 || level > this.gate) this.openUntil = time + HOLD;
		this.playing = time <= this.openUntil && this.openUntil - time <= HOLD;
		if (!this.playing && track.channels === 1) data = Aac.SILENCE;
		this.send(false, track, time, data, true);
	};
	P.setGate = function (gate) { this.gate = gate; this.openUntil = -1; }; // decide again from the next piece of sound

	// ---- towards the player ----
	P.send = function (video, track, time, data, key) { // leaves out what is skipped, and closes every gap
		var o = this.out, wait, start, difference;
		if (video) {
			if (key) { o.gap = this.keyGap; o.lastKey = time; }
			if (o.skip && o.from < 0 && o.gap) { // begin so that the skipped part ends at a complete picture: the others build on the one before
				wait = o.lastKey + o.gap - time;
				if (wait <= o.skip) { o.from = time; o.until = time + wait + Math.floor((o.skip - wait) / o.gap) * o.gap - o.gap / 10; }
			}
			if (o.from >= 0) {
				if (!key || time < o.until) return;
				o.cut += time - o.from; o.skip -= time - o.from; o.until = time; o.from = -1; // the times go on as if nothing was left out
				if (o.skip < 45000) o.skip = 0; // complete pictures are far apart: the rest is left out before the next one
			}
			start = Math.round((time - o.cut) * track.scale / 90000);
			if (o.held) { // a picture is sent when the next one is known: only then is it clear how long to show it
				start = Math.max(start, o.held.start + 1);
				if (!o.video.length) o.videoStart = o.held.start;
				o.held.length = start - o.held.start; o.video.push(o.held);
			}
			o.held = { data: data, key: key, start: start };
		} else {
			if (o.from >= 0 ? time >= o.from : time < o.until) return;
			start = (time - o.cut) * track.scale / 90000;
			if (o.nextSound === null) o.nextSound = Math.round(start);
			difference = start - o.nextSound;
			if (difference <= -1024) { this.dropped++; return; }
			if (!o.audio.length) o.audioStart = o.nextSound;
			while (difference >= 1024 && track.channels === 1) { o.audio.push(soundOf(track, Aac.SILENCE)); o.nextSound += 1024; difference -= 1024; this.filler++; }
			o.audio.push(soundOf(track, data)); o.nextSound += 1024;
		}
	};
	var silence = null; // the padded one, made once
	function soundOf(track, data) { // see SOUND_BYTES
		if (Camera.mark && track.channels === 1) data = data !== Aac.SILENCE ? Aac.pad(data, SOUND_BYTES) : silence = silence || Aac.pad(data, SOUND_BYTES);
		return { data: data, length: 1024, key: !Camera.mark };
	}
	P.flush = function () { // hand over what has collected
		var o = this.out, me = this, lists = [], i;
		if (!this.list) return;
		this.list.forEach(function (track) {
			var frames = track.video ? o.video : o.audio;
			if (frames.length) lists.push({ track: track, start: track.video ? o.videoStart : o.audioStart, frames: frames });
		});
		o.video = []; o.audio = [];
		if (this.together) { if (lists.length) this.on.piece('both', pieceOf(lists)); }
		else for (i = 0; i < lists.length; i++) me.on.piece(lists[i].track.video ? 'video' : 'audio', pieceOf([lists[i]]));
	};
	// reserve: how many ms the player still has to show. Each time the network stutters the player pauses, and then stays later for good.
	// So send nothing for as long as it is late, and go on with the newest picture.
	P.late = function (reserve) {
		var time = clock(), o = this.out;
		if (this.goal > GOAL_MS && time - this.raised > 300000) { this.goal -= 500; this.raised = time; }
		if (o.skip) { this.rest = time + 4000; this.smooth = null; return; }
		if (time < this.rest) return;
		this.smooth = this.smooth === null ? reserve : this.smooth * 0.6 + reserve * 0.4;
		if (this.smooth < this.goal + 700) return;
		if (time - this.skipped < 30000 && this.goal < GOAL_MOST_MS) { this.goal = Math.min(GOAL_MOST_MS, this.goal + 500); this.raised = time; } // late again so soon: this network needs a larger reserve
		this.skipped = time;
		if (this.smooth < this.goal + 700) return;
		o.skip = Math.round((this.smooth - this.goal) * 90); this.skips++;
		this.log('the picture is ' + Math.round(this.smooth) + ' ms late, skipping to ' + this.goal + ' ms');
	};

	// ---- numbers for the panel ----
	P.numbers = function () { // what arrives from the camera: { fps, mbps, age: ms since the last picture or -1 }
		var time = clock(), list = this.recent, idle = this.lastPicture < 0 ? 1e9 : time - this.lastPicture, gap = this.keyGap || 4 * 90000, i, n = 0, bytes = 0, newest, first = null, last = null, oldest, span;
		if (!list.length || idle >= 2000) { if (idle >= 2000) this.recent = []; return { fps: 0, mbps: 0, age: this.lastPicture < 0 ? -1 : idle }; }
		newest = list[list.length - 1].time;
		for (i = 0; i < list.length && list[i].time < newest - Math.max(gap, 180000) - 90000; i++);
		if (i) list.splice(0, i);
		oldest = list[0].time;
		for (i = 0; i < list.length; i++) {
			if (list[i].time > newest - gap) bytes += list[i].bytes;
			if (list[i].video && list[i].time > newest - 180000) { if (first === null) first = list[i].time; else n++; last = list[i].time; }
		}
		span = Math.min(gap, newest - oldest);
		return {
			fps: last > first ? n * 90000 / (last - first) * (idle > 600 ? (2000 - idle) / 2000 : 1) : 0,
			mbps: span > 45000 ? bytes * 8 / (span / 90000) / 1e6 : 0, age: idle
		};
	};

	Camera.mark = !!window.WebKitMediaSource && !window.MediaSource; Camera.clock = clock; Camera.understand = understand; Camera.test = test; Camera.TROUBLE = TROUBLE;
	return Camera;
}());
