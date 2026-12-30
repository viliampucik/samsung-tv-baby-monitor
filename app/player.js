// Gives the pieces from camera.js to the browser's <video>, through Media Source Extensions. ES5 only.
// The TV has the draft of July 2012 (WebKitMediaSource, append), today's browsers have the final version (MediaSource, appendBuffer): this hides the difference.
var Player = (function () {
	var RESERVE = 1.2;        // seconds of video to collect before playing starts, and again after it ran dry
	var EMPTY = 0.12;         // less than this left: it is about to run dry
	var LENGTH = 864000;      // seconds: the TV takes the length of the first piece for the whole length, unless it is told a long one (10 days)
	var KEEP = 30;            // seconds of old video to keep, where the browser can remove it
	// on: moved() when the picture goes on, failed(reason) when it has to be opened again, log(text)
	function Player(video, on, options) {
		var me = this;
		me.video = video; me.on = on; me.options = options || {}; me.buffers = {}; me.open = false; me.closed = true; me.playing = false; me.position = -1; me.from = 0; me.movedAt = 0; me.stalls = 0; me.pieces = 0;
		me.reserve = me.options.reserve || RESERVE;
		video.addEventListener('error', function () { if (!me.closed) me.fail('error ' + (video.error ? video.error.code : '')); }, false);
		me.timer = setInterval(function () { me.look(); }, 250);
	}
	var P = Player.prototype;
	Player.source = function () { return window.MediaSource || window.WebKitMediaSource || null; };
	P.log = function (text) { if (this.on.log) this.on.log(text); };
	P.fail = function (reason) { if (this.closed) return; this.stop(); this.on.failed(reason); };
	P.start = function (setups) { // setups: [{ kind, type, data }]
		var me = this, Source = Player.source(), source, once = false;
		me.stop();
		if (!Source) return me.on.failed('no media source');
		me.closed = false; me.buffers = {}; me.playing = false; me.position = -1;
		source = me.source = new Source();
		setups.forEach(function (s) { me.buffers[s.kind] = { type: s.type, waiting: [s.data], buffer: null, first: true }; });
		function opened() {
			if (once || me.source !== source) return;
			once = true;
			try { setups.forEach(function (s) { var b = me.buffers[s.kind]; b.buffer = source.addSourceBuffer(s.type); if (b.buffer.addEventListener) b.buffer.addEventListener('updateend', function () { me.feed(b); }, false); }); }
			catch (e) { return me.fail('cannot add ' + e.name + ' ' + e.code); }
			me.open = true;
			for (var kind in me.buffers) me.feed(me.buffers[kind]);
		}
		source.addEventListener('sourceopen', opened, false); source.addEventListener('webkitsourceopen', opened, false);
		me.address = (window.URL && window.URL.createObjectURL ? window.URL : window.webkitURL).createObjectURL(source);
		me.video.src = me.address;
		if (me.video.load) me.video.load();
	};
	P.piece = function (kind, data) { var b = this.buffers[kind]; if (this.closed || !b) return; b.waiting.push(data); this.pieces++; this.feed(b); };
	P.feed = function (b) {
		if (!this.open || this.closed || !b.buffer) return;
		while (b.waiting.length && !b.buffer.updating) {
			try { if (b.buffer.appendBuffer) b.buffer.appendBuffer(b.waiting[0]); else b.buffer.append(b.waiting[0]); }
			catch (e) {
				if (e.name === 'QuotaExceededError' && this.trim(b, 5)) return;
				return this.fail('cannot append ' + e.name + ' ' + e.code);
			}
			b.waiting.shift();
			if (b.first && b.buffer.append) { b.first = false; try { this.source.duration = LENGTH; } catch (e) { this.log('length refused: ' + e.name); } }
		}
	};
	P.trim = function (b, keep) { // remove old video, where that is possible. The TV's version cannot
		var from, until = this.video.currentTime - keep;
		try {
			if (!b.buffer.remove || b.buffer.updating || !b.buffer.buffered.length) return false;
			from = b.buffer.buffered.start(0);
			if (until - from < 10) return false;
			b.buffer.remove(from, until);
			return true;
		} catch (e) { return false; }
	};
	P.ahead = function () { // seconds that are still to be shown, or -1
		var list = this.video.buffered, i, at = this.video.currentTime;
		if (this.closed || !list || !list.length) return -1;
		for (i = 0; i < list.length; i++) if (at <= list.end(i) + 0.05) return Math.max(0, list.end(list.length - 1) - Math.max(at, list.start(i)));
		return 0;
	};
	P.look = function () {
		var v = this.video, at, ahead, list, kind, me = this, promise;
		if (this.closed || !this.open) return;
		at = v.currentTime; ahead = this.ahead();
		if (at !== this.position && this.playing) {
			if (this.position >= 0 && at > this.from + 0.05) { this.movedAt = Camera.clock(); this.on.moved(at); } // our own small jump at the start is no moving picture
			this.position = at;
		}
		if (!this.playing) {
			if (ahead < this.reserve) return;
			list = v.buffered;
			this.from = at;
			if (at < list.start(0)) { this.from = list.start(0) + 0.01; try { v.currentTime = this.from; } catch (e) {} }
			this.playing = true; this.position = at;
			promise = v.play();
			if (promise && promise.then) promise.then(null, function (e) { me.log('play refused: ' + e.name); if (e.name === 'NotAllowedError' && !v.muted) { v.muted = true; me.playing = false; } else if (e.name !== 'AbortError') me.playing = false; });
		} else if (ahead < EMPTY && !this.options.never) { // it runs dry: keep the last picture, and collect a little before going on
			this.playing = false; this.stalls++; v.pause();
		}
		for (kind in this.buffers) this.trim(this.buffers[kind], KEEP);
	};
	P.stop = function () {
		var urls = window.URL && window.URL.revokeObjectURL ? window.URL : window.webkitURL;
		if (this.closed) return;
		this.closed = true; this.open = false; this.playing = false; this.source = null; this.buffers = {};
		try { this.video.pause(); this.video.removeAttribute('src'); if (this.video.load) this.video.load(); } catch (e) {}
		try { if (urls && this.address) urls.revokeObjectURL(this.address); } catch (e) {}
	};
	return Player;
}());
